'use strict';
/**
 * Regression: recordProgress must reject negative/zero/fractional/NaN/unsafe
 * deltas before any write so progress, claimed and streak stay unchanged.
 */
jest.mock('../../src/config/database', () =>
  require('knex')({
    client: 'sqlite3',
    connection: ':memory:',
    useNullAsDefault: true,
  })
);

const QuestModel = require('../../src/models/Quest.model');
const db = require('../../src/config/database');

describe('QuestModel.recordProgress rejects invalid deltas', () => {
  beforeAll(async () => {
    await db.schema.createTable('quests', (table) => {
      table.increments('id').primary();
      table.string('quest_id', 50).unique().notNullable();
      table.string('title', 100).notNullable();
      table.integer('target').notNullable();
    });
    await db.schema.createTable('user_quests', (table) => {
      table.increments('id').primary();
      table.integer('user_id').unsigned().notNullable();
      table.integer('quest_id').unsigned().notNullable();
      table.integer('progress').notNullable().defaultTo(0);
      table.boolean('claimed').notNullable().defaultTo(false);
      table.integer('streak').notNullable().defaultTo(0);
      table.timestamp('updated_at');
      table.unique(['user_id', 'quest_id']);
    });

    await db('quests').insert({
      quest_id: 'delta-guard-test',
      title: 'Delta Guard',
      target: 5,
    });
    const quest = await db('quests').where({ quest_id: 'delta-guard-test' }).first();
    await db('user_quests').insert({
      user_id: 999001,
      quest_id: quest.id,
      progress: 2,
      claimed: false,
      streak: 1,
    });
  });

  afterAll(async () => {
    await db.destroy();
  });

  async function snapshot() {
    return db('user_quests').where({ user_id: 999001 }).first();
  }

  const invalidDeltas = [
    ['negative', -1],
    ['zero', 0],
    ['fractional', 1.5],
    ['NaN', NaN],
    ['unsafe large', Number.MAX_SAFE_INTEGER + 1],
    ['Infinity', Infinity],
    ['string', '3'],
    ['null', null],
  ];

  for (const [label, delta] of invalidDeltas) {
    it(`rejects ${label} delta without changing progress/claimed/streak`, async () => {
      const before = await snapshot();
      const result = await QuestModel.recordProgress(999001, 'delta-guard-test', delta);
      expect(result).toBeNull();
      const after = await snapshot();
      expect(after.progress).toBe(before.progress);
      expect(after.claimed).toBe(before.claimed);
      expect(after.streak).toBe(before.streak);
    });
  }

  it('valid positive safe-integer delta still clamps and advances streak once', async () => {
    const result = await QuestModel.recordProgress(999001, 'delta-guard-test', 10);
    expect(result).not.toBeNull();
    expect(result.progress).toBe(5); // clamped to target
    expect(result.streak).toBe(2); // advanced exactly once
    expect(Boolean(result.claimed)).toBe(false);
  });
});
