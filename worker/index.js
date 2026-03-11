/**
 * Cloudflare Worker — OpenSea API Proxy
 *
 * Keeps the OPENSEA_API_KEY secret server-side.
 * Deploy with: npx wrangler deploy
 *
 * Environment variable (set via wrangler secret):
 *   OPENSEA_API_KEY — your OpenSea API key
 *
 * Routes:
 *   GET /api/wallet/:address  — returns XP, treasures, and campaign data
 */

const OPENSEA_BASE = 'https://api.opensea.io/api/v2';

// Collections to scan for campaign treasures (add your slugs here)
const CAMPAIGN_COLLECTIONS = [
  'opensea-tropics',
  'opensea-gemesis',
];

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export default {
  async fetch(request, env) {
    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // Route: GET /api/wallet/:address
    const walletMatch = path.match(/^\/api\/wallet\/(.+)$/);
    if (walletMatch && request.method === 'GET') {
      const address = walletMatch[1];
      return handleWalletLookup(address, env);
    }

    // Health check
    if (path === '/api/health') {
      return jsonResponse({ status: 'ok' });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  },
};

async function handleWalletLookup(address, env) {
  const apiKey = env.OPENSEA_API_KEY;
  if (!apiKey) {
    return jsonResponse(
      { error: 'OPENSEA_API_KEY not configured. Run: npx wrangler secret put OPENSEA_API_KEY' },
      500
    );
  }

  // Validate address format
  const isAddress = /^0x[a-fA-F0-9]{40}$/.test(address);
  const isENS = address.endsWith('.eth');
  if (!isAddress && !isENS) {
    return jsonResponse({ error: 'Invalid wallet address or ENS name' }, 400);
  }

  const headers = {
    accept: 'application/json',
    'x-api-key': apiKey,
  };

  try {
    // Fetch NFTs across campaign collections in parallel
    const nftPromises = CAMPAIGN_COLLECTIONS.map((slug) =>
      fetch(
        `${OPENSEA_BASE}/chain/ethereum/account/${address}/nfts?collection=${slug}&limit=50`,
        { headers }
      ).then(async (res) => {
        if (!res.ok) return [];
        const data = await res.json();
        return (data.nfts || []).map((nft) => ({
          name: nft.name || nft.identifier || 'Unnamed',
          collection: nft.collection || slug,
          image: nft.image_url || nft.display_image_url || null,
          rarity: classifyRarity(nft),
          opensea_url: nft.opensea_url || null,
        }));
      })
    );

    // Fetch account info
    const accountPromise = fetch(
      `${OPENSEA_BASE}/accounts/${address}`,
      { headers }
    ).then(async (res) => {
      if (!res.ok) return null;
      return res.json();
    });

    const [nftResults, account] = await Promise.all([
      Promise.all(nftPromises),
      accountPromise,
    ]);

    const allNfts = nftResults.flat();

    // Build response — XP is estimated from on-chain activity
    // Replace with real XP endpoint when OpenSea exposes one
    const xp = estimateXP(allNfts);

    return jsonResponse({
      address,
      username: account?.username || null,
      xp: xp.total,
      level: xp.level,
      xpHistory: xp.history,
      nfts: allNfts,
    });
  } catch (err) {
    return jsonResponse({ error: 'Failed to fetch from OpenSea', details: err.message }, 502);
  }
}

/**
 * Classify rarity based on NFT traits or metadata.
 * Adjust logic based on actual campaign trait structure.
 */
function classifyRarity(nft) {
  const traits = nft.traits || [];
  const rarityTrait = traits.find(
    (t) => t.trait_type && t.trait_type.toLowerCase() === 'rarity'
  );
  if (rarityTrait) {
    const val = rarityTrait.value.toLowerCase();
    if (['legendary', 'epic', 'rare', 'common'].includes(val)) return val;
  }
  // Fallback: use token ID ranges or random assignment
  return 'common';
}

/**
 * Estimate XP from collected NFTs.
 * Replace with real campaign XP API when available.
 */
function estimateXP(nfts) {
  const pointsMap = { legendary: 1000, epic: 500, rare: 250, common: 100 };
  let total = 0;
  const history = [];

  for (const nft of nfts) {
    const pts = pointsMap[nft.rarity] || 100;
    total += pts;
    history.push({
      action: `Collected: ${nft.name}`,
      points: pts,
      date: new Date().toISOString().split('T')[0],
      icon: nft.rarity === 'legendary' ? '🏆' : nft.rarity === 'epic' ? '💎' : '🎁',
    });
  }

  const level = Math.floor(total / 500) + 1;
  return { total, level, history };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
    },
  });
}
