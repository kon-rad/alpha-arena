/** Persistence contract for registry publication and caller reviews. */
export function sqliteRegistry(db) {
  return {
    async draft(id, owner) {
      return db
        .prepare('SELECT * FROM drafts WHERE id=? AND owner=?')
        .get(id, owner);
    },
    async published(id) {
      return db
        .prepare('SELECT registry FROM published_characters WHERE id=?')
        .get(id);
    },
    async launch(id, owner) {
      return db
        .prepare('SELECT * FROM character_launches WHERE id=? AND owner=?')
        .get(id, owner);
    },
    async prepareLaunch(id, owner, revision, snapshot, deployment, uri) {
      db.prepare(
        'INSERT INTO character_launches(id,owner,revision,snapshot,deployment,metadata_uri) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,snapshot=excluded.snapshot,deployment=excluded.deployment,metadata_uri=excluded.metadata_uri WHERE character_launches.tx_hash IS NULL',
      ).run(id, owner, revision, snapshot, deployment, uri);
    },
    async pendingLaunch(tx, id, revision, deployment) {
      db.prepare(
        'UPDATE character_launches SET tx_hash=? WHERE id=? AND revision=? AND deployment=?',
      ).run(tx, id, revision, deployment);
    },
    async failedLaunch(id, tx) {
      db.prepare(
        'UPDATE character_launches SET tx_hash=NULL WHERE id=? AND tx_hash=?',
      ).run(id, tx);
    },
    async publish(id, owner, address, snapshot, registry, tx) {
      db.prepare(
        'INSERT INTO published_characters(id,owner,address,snapshot,registry,tx_hash) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
      ).run(id, owner, address, snapshot, registry, tx);
    },
    async reviewCall(id, owner) {
      return db
        .prepare(
          'SELECT c.persona,c.status,p.registry,p.address FROM analyst_calls c LEFT JOIN published_characters p ON p.id=c.persona WHERE c.id=? AND c.owner=?',
        )
        .get(id, owner);
    },
    async review(id) {
      return db
        .prepare('SELECT * FROM analyst_reviews WHERE call_id=?')
        .get(id);
    },
    async prepareReview(id, persona, nonce, stars, deployment) {
      db.prepare(
        'INSERT INTO analyst_reviews(call_id,persona,nonce,stars,deployment) VALUES(?,?,?,?,?) ON CONFLICT(call_id) DO UPDATE SET stars=excluded.stars,deployment=excluded.deployment WHERE analyst_reviews.tx_hash IS NULL',
      ).run(id, persona, nonce, stars, deployment);
    },
    async pendingReview(tx, id) {
      db.prepare(
        'UPDATE analyst_reviews SET tx_hash=? WHERE call_id=? AND verified_at IS NULL',
      ).run(tx, id);
    },
    async failedReview(id, tx) {
      db.prepare(
        'UPDATE analyst_reviews SET tx_hash=NULL WHERE call_id=? AND tx_hash=? AND verified_at IS NULL',
      ).run(id, tx);
    },
    async finalizeReview(verified, revoked, tx, index, id, stars, deployment) {
      db.prepare(
        'UPDATE analyst_reviews SET verified_at=?,revoked=?,tx_hash=?,feedback_index=? WHERE call_id=? AND stars=? AND deployment=?',
      ).run(verified, revoked, tx, index, id, stars, deployment);
    },
  };
}
function integerFields(row, names) {
  if (!row) return row;
  row = { ...row };
  for (const key of names) {
    const n = Number(row[key]);
    if (!Number.isSafeInteger(n)) throw Error(`Invalid registry ${key}`);
    row[key] = n;
  }
  return row;
}
export function postgresRegistry(sql, { schema = 'public' } = {}) {
  if (typeof sql !== 'function' || typeof sql.unsafe !== 'function')
    throw new TypeError('PostgreSQL client required');
  if (
    !/^[a-z][a-z0-9_]{0,39}$/.test(schema) ||
    schema.startsWith('pg_') ||
    schema === 'information_schema'
  )
    throw new TypeError('Invalid account schema');
  const t = (name) => `"${schema}"."${name}"`;
  const one = async (query, params) => (await sql.unsafe(query, params))[0];
  return {
    async draft(id, owner) {
      return integerFields(
        await one(`SELECT * FROM ${t('drafts')} WHERE id=$1 AND owner=$2`, [
          id,
          owner,
        ]),
        ['revision'],
      );
    },
    async published(id) {
      return one(
        `SELECT registry FROM ${t('published_characters')} WHERE id=$1`,
        [id],
      );
    },
    async launch(id, owner) {
      return integerFields(
        await one(
          `SELECT * FROM ${t('character_launches')} WHERE id=$1 AND owner=$2`,
          [id, owner],
        ),
        ['revision'],
      );
    },
    async prepareLaunch(id, owner, revision, snapshot, deployment, uri) {
      await sql.unsafe(
        `INSERT INTO ${t('character_launches')} AS existing (id,owner,revision,snapshot,deployment,metadata_uri) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,snapshot=excluded.snapshot,deployment=excluded.deployment,metadata_uri=excluded.metadata_uri WHERE existing.tx_hash IS NULL`,
        [id, owner, revision, snapshot, deployment, uri],
      );
    },
    async pendingLaunch(tx, id, revision, deployment) {
      await sql.unsafe(
        `UPDATE ${t('character_launches')} SET tx_hash=$1 WHERE id=$2 AND revision=$3 AND deployment=$4`,
        [tx, id, revision, deployment],
      );
    },
    async failedLaunch(id, tx) {
      await sql.unsafe(
        `UPDATE ${t('character_launches')} SET tx_hash=NULL WHERE id=$1 AND tx_hash=$2`,
        [id, tx],
      );
    },
    async publish(id, owner, address, snapshot, registry, tx) {
      await sql.unsafe(
        `INSERT INTO ${t('published_characters')}(id,owner,address,snapshot,registry,tx_hash) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,
        [id, owner, address, snapshot, registry, tx],
      );
    },
    async reviewCall(id, owner) {
      return one(
        `SELECT c.persona,c.status,p.registry,p.address FROM ${t('analyst_calls')} c LEFT JOIN ${t('published_characters')} p ON p.id=c.persona WHERE c.id=$1 AND c.owner=$2`,
        [id, owner],
      );
    },
    async review(id) {
      return integerFields(
        await one(`SELECT * FROM ${t('analyst_reviews')} WHERE call_id=$1`, [
          id,
        ]),
        ['stars', 'revoked'],
      );
    },
    async prepareReview(id, persona, nonce, stars, deployment) {
      await sql.unsafe(
        `INSERT INTO ${t('analyst_reviews')} AS existing (call_id,persona,nonce,stars,deployment) VALUES($1,$2,$3,$4,$5) ON CONFLICT(call_id) DO UPDATE SET stars=excluded.stars,deployment=excluded.deployment WHERE existing.tx_hash IS NULL`,
        [id, persona, nonce, stars, deployment],
      );
    },
    async pendingReview(tx, id) {
      await sql.unsafe(
        `UPDATE ${t('analyst_reviews')} SET tx_hash=$1 WHERE call_id=$2 AND verified_at IS NULL`,
        [tx, id],
      );
    },
    async failedReview(id, tx) {
      await sql.unsafe(
        `UPDATE ${t('analyst_reviews')} SET tx_hash=NULL WHERE call_id=$1 AND tx_hash=$2 AND verified_at IS NULL`,
        [id, tx],
      );
    },
    async finalizeReview(verified, revoked, tx, index, id, stars, deployment) {
      await sql.unsafe(
        `UPDATE ${t('analyst_reviews')} SET verified_at=$1,revoked=$2,tx_hash=$3,feedback_index=$4 WHERE call_id=$5 AND stars=$6 AND deployment=$7`,
        [verified, revoked, tx, index, id, stars, deployment],
      );
    },
  };
}
