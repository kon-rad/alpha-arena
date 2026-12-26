import { createNewsOffer } from './newsOffer.js';
import { postgresAccountStores } from './postgresAccountStores.js';
import { leaderboardWalletReader } from './advisorReserve.js';
import { payoutReader } from './payouts.js';
import { revenueReader } from './revenue.js';
import { reviewCall } from './reputation.js';
import { createCallBilling } from './callBilling.js';
import { callHistory } from './callHistory.js';
import { createAnalystRuntime } from './analystRuntime.js';
import { launchCharacter, registryConfig } from './registry.js';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import postgres from 'postgres';
import { agentNetwork } from './agentNetwork.js';
import { externalAgentCalls } from './externalAgentCalls.js';

const reject = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const hash = (token) => createHash('sha256').update(token).digest('hex');
export function signer(message, signature) {
  if (!/^0x[0-9a-f]{130}$/i.test(signature)) return null;
  try {
    const sig = signature.slice(2),
      v = parseInt(sig.slice(128), 16);
    const proof = secp256k1.Signature.fromCompact(
      sig.slice(0, 128),
    ).addRecoveryBit(v >= 27 ? v - 27 : v);
    const prefix =
      '\x19Ethereum Signed Message:\n' + Buffer.byteLength(message);
    const pub = proof
      .recoverPublicKey(keccak_256(Buffer.from(prefix + message)))
      .toRawBytes(false);
    return '0x' + hex(keccak_256(pub.slice(1)).slice(-20));
  } catch {
    return null;
  }
}
async function payload(req, limit = 16384) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
    reject(415, 'JSON required');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) reject(413, 'Request too large');
    chunks.push(c);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value;
  } catch {}
  reject(400, 'Invalid JSON');
}
const textField = (v, max, required = false) => {
  if (typeof v !== 'string' || v.trim().length > max || (required && !v.trim()))
    reject(400, 'Invalid field length');
  return v.trim();
};
const AVATAR_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const AVATAR_MAX_BYTES = 512 * 1024;
function matchesImageSignature(mimeType, data) {
  if (mimeType === 'image/png') {
    return (
      data.length >= 8 &&
      data[0] === 0x89 &&
      data[1] === 0x50 &&
      data[2] === 0x4e &&
      data[3] === 0x47 &&
      data[4] === 0x0d &&
      data[5] === 0x0a &&
      data[6] === 0x1a &&
      data[7] === 0x0a
    );
  }
  if (mimeType === 'image/jpeg') {
    return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    return (
      data.length >= 12 &&
      data.subarray(0, 4).toString('ascii') === 'RIFF' &&
      data.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}
async function imagePayload(req, limit = AVATAR_MAX_BYTES) {
  const mimeType = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!AVATAR_MIME_TYPES.has(mimeType))
    reject(415, 'Upload a PNG, JPEG, or WebP image');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) reject(413, 'Avatar image must be 512 KB or smaller');
    chunks.push(c);
  }
  const data = Buffer.concat(chunks);
  if (!data.length) reject(400, 'Image file is empty');
  if (!matchesImageSignature(mimeType, data)) reject(400, 'Invalid image file');
  const etag = createHash('sha256').update(data).digest('hex').slice(0, 16);
  return { mimeType, data, etag };
}
function avatarUrlFor(owner, meta) {
  if (!owner || !meta?.etag) return null;
  return (
    '/api/v1/users/' +
    encodeURIComponent(owner) +
    '/avatar?v=' +
    encodeURIComponent(meta.etag)
  );
}
export function accounts({
  origin = process.env.ARENA_ORIGIN,
  databaseUrl = process.env.DATABASE_URL,
  accountSchema = process.env.ARENA_ACCOUNT_SCHEMA || 'public',
  postgresFactory = postgresAccountStores,
  runtime = createAnalystRuntime(),
  readRevenue = revenueReader(),
  payouts = payoutReader(),
  readWallet = leaderboardWalletReader(),
  billing = null,
  personalSourceStore = null,
  marketplaceCreditsStore = null,
} = {}) {
  let activeBilling = billing ?? createCallBilling();
  let activePersonalSources = personalSourceStore;
  let activeMarketplaceCredits = marketplaceCreditsStore;
  let conversations = callHistory(runtime, activeBilling);
  const newsOffer = createNewsOffer();
  let stores;
  let pendingPostgres;
  let preferencesSql;
  let preferencesExtension;
  let preferencesMigration;
  async function preferenceStore() {
    if (!databaseUrl)
      reject(503, 'Wallet preferences require PostgreSQL (DATABASE_URL)');
    preferencesSql ??= postgres(databaseUrl, {
      max: 4,
      connect_timeout: 5,
      onnotice() {},
    });
    preferencesExtension ??=
      preferencesSql`CREATE EXTENSION IF NOT EXISTS vector`.catch((error) => {
        preferencesExtension = null;
        throw error;
      });
    await preferencesExtension;
    preferencesMigration ??= preferencesSql`
      CREATE TABLE IF NOT EXISTS arena_wallet_preferences (
        wallet_address text PRIMARY KEY CHECK (wallet_address = lower(wallet_address)),
        settings jsonb NOT NULL DEFAULT '{}'::jsonb,
        revision integer NOT NULL DEFAULT 1,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `.catch((error) => {
      preferencesMigration = null;
      throw error;
    });
    await preferencesMigration;
    return preferencesSql;
  }
  function connect() {
    if (stores) return;
    if (!pendingPostgres) {
      // Publish the bundle only after the database and all seed operations
      // have succeeded; concurrent requests share one initialization.
      pendingPostgres = (async () => {
        const next = postgresFactory({ url: databaseUrl, schema: accountSchema });
        try {
          await next.ready();
          await next.personas.initialize();
          await next.agentNetwork.initialize();
          activeBilling = createCallBilling({ store: next.billing });
          conversations = callHistory(runtime, activeBilling);
          stores = next;
        } catch (error) {
          await next.close();
          throw error;
        }
      })().catch((error) => { pendingPostgres = null; throw error; });
    }
    return pendingPostgres;
  }
  const handle = async (req, res, path, send) => {
    if (
      !/^(?:auth\/|me(?:\/|$)|users\/|agents(?:\/|$)|external-agents(?:\/|$)|agent-keys(?:\/|$)|agent-forums(?:\/|$)|agent-sessions(?:\/|$)|agent-runtime(?:\/|$)|datasets(?:\/|$)|data-products$|personal-sources(?:\/|$)|preferences$|registry\/config$|calls\/capabilities$)/.test(
        path,
      )
    )
      return false;
    const method = req.method;
    const get = method === 'GET';
    try {
      if ((path === 'agents' || path.startsWith('agents/')) && get) {
        await connect();
        const metadataPath = /^agents\/([\w-]+)\/registration$/.exec(path);
        if (metadataPath) {
          const persona = (await stores.personas.list()).find(
            (item) => item.id === metadataPath[1],
          );
          if (!persona?.registry || !origin?.startsWith('https://'))
            reject(404, 'Not found');
          const paid = await activeBilling.supportsCharacter(persona);
          const active =
            runtime.capabilities().llm === true &&
            (paid || activeBilling.mode === 'free');
          send(200, {
            type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
            name: persona.name,
            description: persona.description,
            ...(persona.avatar ? { image: persona.avatar } : {}),
            active,
            x402Support: active && paid,
            services: [
              {
                name: 'web',
                endpoint: new URL('/agents/' + persona.id, origin).href,
              },
            ],
            registrations: [
              {
                agentId: persona.registry.agentId,
                agentRegistry:
                  'eip155:' +
                  persona.registry.chainId +
                  ':' +
                  persona.registry.address,
              },
            ],
          });
          return true;
        }
        const payoutPath =
          /^agents\/([\w-]+)\/payout(?:\/(0x[\da-f]{64}))?$/i.exec(path);
        if (payoutPath) {
          const persona = (await stores.personas.list()).find(
            (item) => item.id === payoutPath[1],
          );
          if (!persona) reject(404, 'Character not found');
          send(200, await payouts.read(persona, payoutPath[2]));
          return true;
        }
        const items = await stores.personas.directory(await readRevenue());
        if (path === 'agents')
          send(200, {
            items: await Promise.all(
              items.map(async (item) => ({
                ...item,
                reserveWallet: await readWallet(item.id),
              })),
            ),
          });
        else {
          const item = items.find((c) => c.id === path.slice(7));
          if (!item) {
            const external = await stores.agentDirectory.byId(path.slice(7));
            if (!external) reject(404, 'Not found');
            const item = {
              id: external.id,
              name: external.name,
              title: external.services.join(' · '),
              description: external.description,
              specialties: external.services,
              accent: '#78d4ca',
              avatar: null,
              rateUsdMicrosPerSecond: null,
              completedChats: null,
              rating: null,
              owner: { kind: 'external', label: 'External agent' },
              registry: { agentId: external.tokenId, chainId: external.chainId, address: external.registry },
              serviceEndpoint: external.serviceEndpoint,
              verification: external.verification,
              isExternal: true,
              payoutAvailable: false,
            };
            send(200, { item });
            return true;
          }
          send(200, {
            item: {
              ...item,
              reserveWallet: await readWallet(item.id),
              payoutAvailable: payouts.has(item.id),
            },
          });
        }
        return true;
      }
      if (path === 'registry/config' && get) {
        send(200, registryConfig());
        return true;
      }
      if (path === 'data-products' && get) {
        const { createMarketplaceCreditsStore } = await import('./marketplaceCredits.js');
        activeMarketplaceCredits ??= createMarketplaceCreditsStore();
        send(200, activeMarketplaceCredits.listProducts());
        return true;
      }
      const site =
        origin ||
        (req.socket.encrypted ? 'https://' : 'http://') + req.headers.host;
      const host = new URL(site);
      if (origin && host.host !== req.headers.host)
        reject(403, 'Origin mismatch');
      if (
        host.protocol !== 'https:' &&
        !['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname)
      )
        reject(403, 'HTTPS required for wallet sign-in');
      if (
        !origin &&
        !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(site).hostname)
      )
        reject(403, 'Configure ARENA_ORIGIN for this host');
      const agentBearer = /^Bearer\s+aar_[a-f0-9]{64}$/i.test(req.headers.authorization || '');
      if (!get && req.headers.origin !== site && !agentBearer) reject(403, 'Origin mismatch');
      await connect();
      if (agentBearer && !(await stores.agentDirectory.authenticatedAgent(req))) reject(401, 'Invalid agent API key');
      const cookie =
        (req.headers.cookie || '').match(
          /(?:^|;\s*)arena_session=([a-f0-9]{64})(?:;|$)/,
        )?.[1] || '';
      const credential = hash(cookie);
      const auth = stores.auth;
      const user = await auth.userForSession(credential, site, Date.now());
      const streamOffer = /^me\/data-streams\/([a-z0-9-]+)\/offer$/.exec(path);
      if ((streamOffer || path === 'me/news-demo/offer') && method === 'POST') {
        const body = await payload(req);
        const offer = await newsOffer({ store: stores.newsOffers, user, requestId: body.requestId, origin: site, streamId: streamOffer?.[1] || 'worldnewsapi' });
        send(200, offer);
        return true;
      }
      if (await agentNetwork({ req, path, method, user, send, networkStore: stores.agentNetwork, authenticateAgent: () => stores.agentDirectory.authenticatedAgent(req) })) return true;
      if (await externalAgentCalls({ req, path, user, send, sessionStore: stores.externalAgentSessions, findAgent: (id) => stores.agentDirectory.byId(id), authenticateAgent: () => stores.agentDirectory.authenticatedAgent(req) })) return true;
      const stillSignedIn = () => auth.isSessionActive(credential, user?.id || '', Date.now());
      if (path === 'datasets' || path.startsWith('datasets/')) {
        const agent = !user ? await stores.agentDirectory.authenticatedAgent(req) : null;
        const datasetUser = user || (agent ? await stores.profiles.findUser(agent.owner) : null);
        if (!get && !datasetUser) reject(401, 'Wallet sign in or agent API key required');
        const { datasetRoutes } = await import('./datasets.js');
        if (await datasetRoutes({ user: datasetUser, req, res, path, send, datasetStore: stores.datasets }))
          return true;
        reject(404, 'Not found');
      }
      if (path === 'personal-sources' || path.startsWith('personal-sources/')) {
        if (!user) reject(401, 'Wallet sign in required');
        const { createPersonalSourceStore, personalSourceRoutes } = await import('./personalSources.js');
        activePersonalSources ??= createPersonalSourceStore();
        if (await personalSourceRoutes({ user, req, res, path, send, store: activePersonalSources }))
          return true;
        reject(404, 'Not found');
      }
      if (path === 'me/credits' && get) {
        if (!user) reject(401, 'Wallet sign in required');
        const { createMarketplaceCreditsStore } = await import('./marketplaceCredits.js');
        activeMarketplaceCredits ??= createMarketplaceCreditsStore();
        send(200, activeMarketplaceCredits.getAccountSummary(user.id));
        return true;
      }
      if (path === 'me/credits/topups/quotes' && method === 'POST') {
        if (!user) reject(401, 'Wallet sign in required');
        const body = await payload(req);
        const { createMarketplaceCreditsStore } = await import('./marketplaceCredits.js');
        activeMarketplaceCredits ??= createMarketplaceCreditsStore();
        send(201, activeMarketplaceCredits.createTopupQuote(user.id, body));
        return true;
      }
      if (path === 'me/data-purchases' && method === 'POST') {
        if (!user) reject(401, 'Wallet sign in required');
        const body = await payload(req);
        const { createMarketplaceCreditsStore } = await import('./marketplaceCredits.js');
        activeMarketplaceCredits ??= createMarketplaceCreditsStore();
        send(201, activeMarketplaceCredits.purchasePack(user.id, body));
        return true;
      }
      if (path === 'me/data-authorize' && get) {
        const resource = new URL(req.url, 'http://localhost').searchParams.get('resource') || '';
        const { createMarketplaceCreditsStore } = await import('./marketplaceCredits.js');
        activeMarketplaceCredits ??= createMarketplaceCreditsStore();
        send(200, activeMarketplaceCredits.authorizeResource(user?.id || null, resource));
        return true;
      }
      if (await reviewCall({ user, req, path, payload, send, registryStore: stores.registry })) return true;
      if (
        await conversations({
          user,
          req,
          res,
          path,
          send,
          payload,
          stillSignedIn,
          callStore: stores.calls,
          callMemoryStore: stores.memory,
          characters: () => stores.personas.list(),
          computeStore: stores.compute,
          researchStore: stores.research,
        })
      )
        return true;
      const setCookie = (value, age) =>
        res.setHeader(
          'Set-Cookie',
          'arena_session=' +
            value +
            '; Path=/api/v1; HttpOnly; SameSite=Strict; Max-Age=' +
            age +
            (site.startsWith('https:') ? '; Secure' : ''),
        );
      if (path === 'auth/challenges' && method === 'POST') {
        const body = await payload(req),
          address = String(body.address).toLowerCase();
        if (
          !/^0x[a-f0-9]{40}$/.test(address) ||
          !['0x1', '0x89', '0x127', '0x128', '0x7e4', '0x7e5'].includes(body.chainId)
        )
          reject(400, 'Select Ethereum, Polygon, Hedera or Ronin');
        const id = hex(randomBytes(20)),
          expiry = Date.now() + 300000;
        const message =
          new URL(site).host +
          ' wants you to sign in with your Ethereum account:\n' +
          address +
          '\n\nSign in to AlphaArena.\n\nURI: ' +
          site +
          '\nVersion: 1\nChain ID: ' +
          Number(body.chainId) +
          '\nNonce: ' +
          id +
          '\nIssued At: ' +
          new Date().toISOString() +
          '\nExpiration Time: ' +
          new Date(expiry).toISOString();
        if (!(await auth.createChallenge({ id, address, origin: site, message, expiry, now: Date.now() })))
          reject(429, 'Too many pending challenges');
        send(201, { id, message, expiry });
      } else if (path === 'auth/sessions' && method === 'POST') {
        const b = await payload(req);
        const c = await auth.findChallenge(String(b.id), site, Date.now());
        if (!c || signer(c.message, b.signature) !== c.address)
          reject(401, 'Invalid or expired signature');
        const token = hex(randomBytes(32));
        const now = Date.now();
        if (!(await auth.consumeChallenge({
          challenge: c,
          now,
          userId: randomUUID(),
          previousToken: credential,
          sessionToken: hash(token),
          sessionExpiry: now + 86400000,
          chainId: '0x' + Number(c.message.match(/\nChain ID: (\d+)\n/)[1]).toString(16),
        }))) reject(401, 'Challenge expired');
        setCookie(token, 86400);
        send(201, { authenticated: true });
      } else if (path === 'auth/session' && method === 'DELETE') {
        await auth.deleteSession(credential);
        setCookie('', 0);
        send(200, { authenticated: false });
      } else if (path === 'auth/session' && get) {
        const avatar = user
          ? await stores.profiles.getAvatarMeta?.(user.id)
          : null;
        send(200, {
          authenticated: !!user,
          address: user?.address,
          chainId: user?.chainId,
          avatarUrl: user ? avatarUrlFor(user.id, avatar) : null,
        });
      } else if (/^users\/[\w-]+\/avatar$/.test(path) && get) {
        const targetId = path.slice(6, -7);
        const allowed =
          user?.id === targetId ||
          Boolean(await stores.profiles.publicProfile(targetId));
        if (!allowed) reject(404, 'Not found');
        const avatar = await stores.profiles.getAvatar?.(targetId);
        if (!avatar) reject(404, 'Not found');
        const tag = '"' + avatar.etag + '"';
        res.setHeader('ETag', tag);
        res.setHeader(
          'Cache-Control',
          user?.id === targetId ? 'private, max-age=3600' : 'public, max-age=3600',
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'");
        if (req.headers['if-none-match'] === tag) {
          res.statusCode = 304;
          res.end();
          return true;
        }
        res.setHeader('Content-Type', avatar.mimeType);
        res.setHeader('Content-Length', String(avatar.data.length));
        res.statusCode = 200;
        res.end(avatar.data);
        return true;
      } else if (path.startsWith('users/') && get) {
        const profile = await stores.profiles.publicProfile(path.slice(6));
        if (!profile) reject(404, 'Not found');
        const personas = stores.personas;
        const [directory, owned, avatar] = await Promise.all([
          personas.directory(await readRevenue()),
          personas.ownedCharacterIds(profile.id),
          stores.profiles.getAvatarMeta?.(profile.id) ?? null,
        ]);
        const ownedIds = new Set(owned);
        send(200, {
          ...profile,
          avatarUrl: avatarUrlFor(profile.id, avatar),
          agents: directory.filter((c) => ownedIds.has(c.id)),
        });
      } else {
        if (!user) reject(401, 'Sign in required');
        if (path === 'preferences' && get) {
          const sql = await preferenceStore();
          const [row] = await sql`
            SELECT settings, revision, updated_at
            FROM arena_wallet_preferences WHERE wallet_address=${user.address.toLowerCase()}
          `;
          send(200, {
            settings: row?.settings ?? {},
            revision: row?.revision ?? 0,
            updatedAt: row?.updated_at ?? null,
          });
          return true;
        } else if (path === 'preferences' && method === 'PATCH') {
          const body = await payload(req, 16384);
          const settings = body.settings;
          const groups = [
            'tickers',
            'workspace',
            'visual',
            'dataLayers',
            'utilities',
            'authoring',
          ];
          if (
            !settings ||
            typeof settings !== 'object' ||
            Array.isArray(settings) ||
            Object.keys(settings).length === 0 ||
            Object.keys(settings).some((key) => !groups.includes(key)) ||
            Buffer.byteLength(JSON.stringify(settings)) > 12000
          )
            reject(400, 'Invalid preferences');
          if (settings.tickers !== undefined) {
            const value = settings.tickers;
            if (
              !value ||
              typeof value !== 'object' ||
              Array.isArray(value) ||
              !Array.isArray(value.enabled) ||
              value.enabled.length > 8 ||
              value.enabled.some(
                (id) => !['crypto', 'ai', 'markets', 'fx'].includes(id),
              ) ||
              typeof value.paused !== 'boolean'
            )
              reject(400, 'Invalid ticker preferences');
          }
          const sql = await preferenceStore();
          const [row] = await sql`
            INSERT INTO arena_wallet_preferences(wallet_address, settings)
            VALUES (${user.address.toLowerCase()}, ${sql.json(settings)})
            ON CONFLICT(wallet_address) DO UPDATE SET
              settings = arena_wallet_preferences.settings || EXCLUDED.settings,
              revision = arena_wallet_preferences.revision + 1,
              updated_at = now()
            RETURNING settings, revision, updated_at
          `;
          send(200, { ...row, updatedAt: row.updated_at });
          return true;
        } else if (
          await launchCharacter({ user, req, path, payload, send, origin, registryStore: stores.registry })
        )
          return true;
        if (path === 'me' && get) {
          const avatar = await stores.profiles.getAvatarMeta?.(user.id);
          send(200, { ...user, avatarUrl: avatarUrlFor(user.id, avatar) });
        } else if (path === 'me/avatar' && (method === 'PUT' || method === 'POST')) {
          const { mimeType, data, etag } = await imagePayload(req);
          await stores.profiles.setAvatar({
            owner: user.id,
            mimeType,
            data,
            etag,
            updatedAt: Date.now(),
          });
          send(200, { avatarUrl: avatarUrlFor(user.id, { etag }) });
        } else if (path === 'me/avatar' && method === 'DELETE') {
          await stores.profiles.deleteAvatar(user.id);
          send(200, { avatarUrl: null });
        } else if (path === 'me' && method === 'PATCH') {
          const b = await payload(req);
          if (typeof b.public !== 'boolean') reject(400, 'Invalid visibility');
          const revision = await stores.profiles.updateProfile({
            owner: user.id,
            name: textField(b.name, 80),
            bio: textField(b.bio, 600),
            visible: b.public,
            revision: b.revision ?? 0,
          });
          if (revision === null)
            reject(409, 'Profile changed. Reopen to load the latest version.');
          send(200, { revision });
        } else if (path === 'me/agents' && get) {
          send(200, { items: await stores.profiles.listDrafts(user.id) });
        } else {
          const create = path === 'me/agents' && method === 'POST';
          if (!create && !/^me\/agents\/[\w-]+$/.test(path))
            reject(404, 'Not found');
          const id = create ? randomUUID() : path.slice(10);
          const profiles = stores.profiles;
          const row = create ? null : await profiles.getDraft(user.id, id);
          if (!create && !row) reject(404, 'Not found');
          if (get) send(200, row);
          else if (create || method === 'PATCH') {
            const b = await payload(req);
            const draft = {
              name: textField(b.name, 80, true),
              description: textField(b.description, 1000, true),
              avatar: textField(b.avatar, 500),
              specialties: textField(b.specialties, 240, true),
              personality: textField(b.personality ?? '', 1200),
            };
            if (draft.avatar && !/^https:\/\/[^\s]+$/.test(draft.avatar))
              reject(400, 'Use an HTTPS avatar URL');
            if (create) {
              const key = req.headers['idempotency-key'];
              if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(key))
                reject(400, 'Idempotency key required');
              const digest = hash(JSON.stringify(draft));
              const result = await profiles.createDraft({ id, owner: user.id, body: draft, requestId: key, requestHash: digest });
              if (result.conflict) reject(409, 'Draft creation key already used');
              send(result.created ? 201 : 200, { id: result.id, revision: result.revision });
            } else {
              const revision = await profiles.updateDraft({ id, owner: user.id, body: draft, revision: b.revision ?? 0 });
              if (revision === null) reject(409, 'Draft changed. Reopen to load the latest version.');
              send(200, { id, revision });
            }
          } else reject(405, 'Method unavailable');
        }
      }
    } catch (e) {
      send(e.status || 503, {
        error: e.status ? e.message : 'Account storage unavailable',
      });
    }
    return true;
  };
  handle.ready = () => Promise.resolve(connect()).then(() => stores.ready());
  handle.authenticatedAgent = async (req) => {
    await connect();
    return stores.agentDirectory.authenticatedAgent(req);
  };
  handle.resolveUser = async (req) => {
    const site = origin || (req.socket?.encrypted ? 'https://' : 'http://') + req.headers.host;
    const host = new URL(site);
    if (host.host !== req.headers.host ||
        (!origin && !['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname)) ||
        (req.headers.origin && req.headers.origin !== site)) return null;
    const cookie =
      (req.headers.cookie || '').match(
        /(?:^|;\s*)arena_session=([a-f0-9]{64})(?:;|$)/,
      )?.[1] || '';
    if (!cookie) return null;
    await connect();
    return stores.auth.userForSession(hash(cookie), site, Date.now());
  };
  handle.close = async () => {
    if (pendingPostgres) await pendingPostgres.catch(() => {});
    await stores?.close();
    if (preferencesSql) await preferencesSql.end();
    if (activePersonalSources && !personalSourceStore) {
      activePersonalSources.close?.();
      activePersonalSources = null;
    }
    if (activeMarketplaceCredits && !marketplaceCreditsStore) {
      activeMarketplaceCredits.close?.();
      activeMarketplaceCredits = null;
    }
    stores = null;
  };
  return handle;
}
