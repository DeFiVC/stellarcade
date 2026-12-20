import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import {
  mapQuests,
  mapSettledRounds,
  parseAmountXlm,
  useQuests,
  useSettledRounds,
  useLeaderboard,
} from "./player-data";
import { ApiClient, type RecentGameItem } from "./typed-api-sdk";

vi.mock("../hooks/useWalletStatus", () => ({
  useWalletStatus: vi.fn(() => ({ address: null, status: "DISCONNECTED" })),
}));

describe("mapQuests", () => {
  it("maps null/undefined/empty input to default catalog with 0 progress and uncompleted", () => {
    const questsFromNull = mapQuests(null);
    expect(questsFromNull.length).toBeGreaterThanOrEqual(3);
    for (const q of questsFromNull) {
      expect(q.progress).toBe(0);
      expect(q.completed).toBe(false);
      expect(q.claimed).toBe(false);
      expect(q.total).toBeGreaterThan(0);
    }

    const questsFromEmpty = mapQuests([]);
    expect(questsFromEmpty).toEqual(questsFromNull);
  });

  it("maps real progress from backend response for known and custom quests", () => {
    const rawDtos = [
      {
        questId: "daily-login",
        progress: 1,
        target: 1,
        claimed: true,
        streak: 3,
      },
      {
        questId: "play-5-games",
        progress: 3,
        target: 5,
        claimed: false,
        streak: 0,
      },
      {
        questId: "win-3-games",
        progress: 3,
        target: 3,
        claimed: false,
        streak: 0,
      },
      {
        questId: "community-challenge",
        progress: 8,
        target: 10,
        claimed: false,
        streak: 1,
      },
    ];

    const mapped = mapQuests(rawDtos);
    expect(mapped).toHaveLength(4);

    const login = mapped.find((q) => q.id === "daily-login");
    expect(login).toBeDefined();
    expect(login?.progress).toBe(1);
    expect(login?.total).toBe(1);
    expect(login?.completed).toBe(true);
    expect(login?.claimed).toBe(true);

    const play = mapped.find((q) => q.id === "play-5-games");
    expect(play).toBeDefined();
    expect(play?.progress).toBe(3);
    expect(play?.total).toBe(5);
    expect(play?.completed).toBe(false);
    expect(play?.claimed).toBe(false);

    const win = mapped.find((q) => q.id === "win-3-games");
    expect(win).toBeDefined();
    expect(win?.progress).toBe(3);
    expect(win?.total).toBe(3);
    expect(win?.completed).toBe(true);
    expect(win?.claimed).toBe(false);

    const custom = mapped.find((q) => q.id === "community-challenge");
    expect(custom).toBeDefined();
    expect(custom?.title).toBe("Community Challenge");
    expect(custom?.progress).toBe(8);
    expect(custom?.total).toBe(10);
    expect(custom?.completed).toBe(false);
  });
});

describe("useQuests hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns default catalog with 0 progress and not loading when no player is connected", () => {
    const { result } = renderHook(() => useQuests(null));

    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeUndefined();
    expect(result.current.items.length).toBeGreaterThanOrEqual(3);
    expect(result.current.items.every((q) => q.progress === 0)).toBe(true);
  });

  it("fetches quests from API when a player address is provided and maps them successfully", async () => {
    vi.spyOn(ApiClient.prototype, "getQuests").mockResolvedValueOnce({
      success: true,
      data: [
        {
          questId: "daily-login",
          progress: 1,
          target: 1,
          claimed: false,
          streak: 1,
        },
        {
          questId: "play-5-games",
          progress: 4,
          target: 5,
          claimed: false,
          streak: 0,
        },
      ],
    });

    const { result } = renderHook(() => useQuests("GALICE123"));

    // Initially loading
    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toHaveLength(2);
    expect(result.current.items[0]).toMatchObject({
      id: "daily-login",
      progress: 1,
      total: 1,
      completed: true,
    });
    expect(result.current.items[1]).toMatchObject({
      id: "play-5-games",
      progress: 4,
      total: 5,
      completed: false,
    });
  });

  it("records error state when API request fails", async () => {
    vi.spyOn(ApiClient.prototype, "getQuests").mockResolvedValueOnce({
      success: false,
      error: {
        code: "API_NETWORK_ERROR",
        message: "Failed to connect to backend",
        category: "network",
        severity: "terminal",
        domain: "api",
      },
    });

    const { result } = renderHook(() => useQuests("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBe("Failed to connect to backend");
  });
});

describe("parseAmountXlm", () => {
  it("keeps finite nonnegative numbers and numeric strings, rejects everything else", () => {
    expect(parseAmountXlm(0)).toBe(0);
    expect(parseAmountXlm(1.5)).toBe(1.5);
    expect(parseAmountXlm("2.25")).toBe(2.25);
    expect(parseAmountXlm(" 3 ")).toBe(3);

    expect(parseAmountXlm(undefined)).toBeNull();
    expect(parseAmountXlm(null)).toBeNull();
    expect(parseAmountXlm("")).toBeNull();
    expect(parseAmountXlm("   ")).toBeNull();
    expect(parseAmountXlm(-1)).toBeNull();
    expect(parseAmountXlm("-0.5")).toBeNull();
    expect(parseAmountXlm(Number.NaN)).toBeNull();
    expect(parseAmountXlm(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseAmountXlm(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(parseAmountXlm("Infinity")).toBeNull();
    expect(parseAmountXlm("not-a-number")).toBeNull();
    expect(parseAmountXlm(true)).toBeNull();
    expect(parseAmountXlm({})).toBeNull();
  });
});

describe("mapSettledRounds", () => {
  const round = (overrides: Record<string, unknown>): RecentGameItem =>
    ({
      id: 1,
      chain_game_id: "41",
      game_type: "coin-flip",
      bet_amount: 10,
      payout: 19.5,
      result: "win",
      status: "resolved",
      created_at: "2026-10-17T12:00:00Z",
      resolved_at: "2026-10-17T12:01:00Z",
      ...overrides,
    }) as unknown as RecentGameItem;

  it("lets only terminal resolved win/loss rows into settled history", () => {
    const mapped = mapSettledRounds([
      round({ id: 1, chain_game_id: "41", result: "win", status: "resolved" }),
      round({ id: 2, chain_game_id: "42", result: "loss", status: "resolved", payout: 0 }),
      // Pending rows are not settled: they must not add losses or totals.
      round({ id: 3, chain_game_id: "43", result: "pending", status: "pending", payout: 0 }),
      round({ id: 4, chain_game_id: "44", result: "win", status: "pending" }),
      // Refunded and unknown statuses are not settled outcomes either.
      round({ id: 5, chain_game_id: "45", result: "refunded", status: "refunded" }),
      round({ id: 6, chain_game_id: "46", result: "", status: "resolved" }),
      round({ id: 7, chain_game_id: "47", result: "win", status: null }),
    ]);

    expect(mapped).toHaveLength(2);
    expect(mapped.map((r) => r.outcome)).toEqual(["WIN", "LOSS"]);
    expect(mapped.filter((r) => r.outcome === "LOSS")).toHaveLength(1);
    expect(mapped.map((r) => r.id)).toEqual(["41", "42"]);
  });

  it("exposes missing or malformed amounts as null instead of a fabricated zero", () => {
    const mapped = mapSettledRounds([
      round({ id: 1, bet_amount: "1.5", payout: "2.25" }),
      round({ id: 2, bet_amount: 0, payout: 0 }),
      round({ id: 3, bet_amount: -1, payout: 0 }),
      round({ id: 4, bet_amount: Number.POSITIVE_INFINITY, payout: Number.NaN }),
      round({ id: 5, bet_amount: "not-a-number", payout: "" }),
      round({ id: 6, bet_amount: undefined, payout: undefined }),
    ]);

    expect(mapped).toHaveLength(6);
    expect(mapped.map((r) => [r.wagerXlm, r.payoutXlm])).toEqual([
      [1.5, 2.25],
      [0, 0],
      [null, 0],
      [null, null],
      [null, null],
      [null, null],
    ]);
  });
});

describe("useSettledRounds hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns empty items and not loading when no player is connected", () => {
    const { result } = renderHook(() => useSettledRounds(null));

    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toEqual([]);
  });

  it("loads and maps recent rounds when player address is provided", async () => {
    vi.spyOn(ApiClient.prototype, "getRecentGames").mockResolvedValueOnce({
      success: true,
      data: {
        items: [
          {
            id: 1,
            chain_game_id: "42",
            game_type: "coin-flip",
            bet_amount: 10,
            payout: 19.5,
            result: "win",
            status: "resolved",
            created_at: "2026-10-17T12:00:00Z",
            resolved_at: "2026-10-17T12:01:00Z",
            server_seed: "seed123",
            commit_hash: "hash123",
            client_seed: "client123",
            nonce: 1,
            range_size: 2,
          },
          {
            id: 2,
            chain_game_id: "43",
            game_type: "dice",
            bet_amount: 5,
            payout: 0,
            result: "loss",
            status: "resolved",
            created_at: "2026-10-17T12:05:00Z",
            resolved_at: "2026-10-17T12:06:00Z",
          },
        ],
        total: 2,
        page: 1,
        pageSize: 10,
        totalPages: 1,
      },
    });

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toHaveLength(2);

    expect(result.current.items[0]).toMatchObject({
      id: "42",
      game: "Coin Flip",
      gameType: "coinflip",
      wagerXlm: 10,
      payoutXlm: 19.5,
      outcome: "WIN",
      serverSeed: "seed123",
      commitHash: "hash123",
      clientSeed: "client123",
      nonce: 1,
      rangeSize: 2,
    });

    expect(result.current.items[1]).toMatchObject({
      id: "43",
      game: "Verifiable Dice Roll",
      gameType: "dice",
      wagerXlm: 5,
      payoutXlm: 0,
      outcome: "LOSS",
    });
  });

  it("handles error state when getRecentGames fails", async () => {
    vi.spyOn(ApiClient.prototype, "getRecentGames").mockResolvedValueOnce({
      success: false,
      error: {
        code: "API_NETWORK_ERROR",
        message: "Failed to load history",
        category: "network",
        severity: "terminal",
        domain: "api",
      },
    });

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBe("Failed to load history");
    expect(result.current.items).toEqual([]);
  });
});

describe("useLeaderboard hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches and maps leaderboard entries parsing decimal scores", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValueOnce({
      success: true,
      data: [
        {
          rank: 1,
          playerAddress: "GBALICE123456789012345678901234567890123456789012345678",
          score: "250.75",
        },
        {
          rank: 2,
          playerAddress: "GBBOB12345678901234567890123456789012345678901234567890",
          score: "120.00",
        },
      ],
    });

    const { result } = renderHook(() => useLeaderboard());

    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toHaveLength(2);

    expect(result.current.items[0].rank).toBe(1);
    expect(result.current.items[0].address).toBe(
      "GBALICE123456789012345678901234567890123456789012345678"
    );
    expect(result.current.items[0].totalVolumeXlm).toBe(250.75);
    expect(result.current.items[0].username).toBe("GBALIC…5678");

    expect(result.current.items[1].rank).toBe(2);
    expect(result.current.items[1].totalVolumeXlm).toBe(120);
  });

  it("handles error state when getLeaderboard fails", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValueOnce({
      success: false,
      error: {
        code: "API_SERVER_ERROR",
        message: "Server unavailable",
        category: "server",
        severity: "retryable",
        domain: "api",
      },
    });

    const { result } = renderHook(() => useLeaderboard());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBe("Server unavailable");
    expect(result.current.items).toEqual([]);
  });
});

