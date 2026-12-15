import { createHash } from 'node:crypto';

/** PostgreSQL agent identity lookup; auth keys remain hashed at rest. */
export function postgresAgentDirectory(sql, { schema = 'public' } = {}) {
  if (typeof sql !== 'function' || typeof sql.unsafe !== 'function')
    throw TypeError('PostgreSQL client required');
  if (
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw TypeError('Invalid account schema');
  const agents = `"${schema}".external_agents`,
    keys = `"${schema}".agent_api_keys`;
  return {
    async authenticatedAgent(req) {
      const token = /^Bearer\s+(aar_[a-f0-9]{64})$/i.exec(
        req.headers.authorization || '',
      )?.[1];
      if (!token) return null;
      const hash = createHash('sha256').update(token).digest('hex');
      const [row] = await sql.unsafe(
        `SELECT a.id,a.owner,a.name,a.description,a.services FROM ${keys} k JOIN ${agents} a ON a.id=k.agent_id WHERE k.token_hash=$1 AND k.revoked_at IS NULL`,
        [hash],
      );
      return row ?? null;
    },
    async byId(id) {
      const [row] = await sql.unsafe(
        `SELECT id,name,description,services,registry,chain_id AS "chainId",token_id AS "tokenId",tx_hash AS "transaction",created_at AS "createdAt",service_endpoint AS "serviceEndpoint" FROM ${agents} WHERE id=$1`,
        [id],
      );
      if (!row) return null;
      const chainId = Number(row.chainId);
      if (!Number.isSafeInteger(chainId))
        throw Error('Agent chain ID exceeds safe integer range');
      return {
        ...row,
        chainId,
        services: JSON.parse(row.services),
        verification: 'unverified',
      };
    },
  };
}
