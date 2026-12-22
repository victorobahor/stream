/* =====================================================
   StreamZone — TypeScript Type Definitions
   ===================================================== */

// ── API response types ──

export interface Sport {
  id: string;
  name: string;
}

export interface TeamInfo {
  name: string;
  badge: string;
}

export interface MatchTeams {
  home?: TeamInfo;
  away?: TeamInfo;
}

export interface StreamSource {
  source: string;
  id: string;
  /** App sport id (football, basketball, …). */
  category?: string;
}

export interface APIMatch {
  id: string;
  title: string;
  category: string;
  /** Competition/league name when supplied by the provider (e.g. `Premier League`, `EFL Championship`). */
  league?: string;
  date: number;
  poster?: string;
  popular: boolean;
  teams?: MatchTeams;
  sources: StreamSource[];
  /** `inprogress` while confirmed live; `offline` when the provider confirmed no live stream yet. */
  status?: string;
}

export interface Stream {
  id: string;
  streamNo: number;
  language: string;
  hd: boolean;
  embedUrl: string;
  source: string;
  /** Present on many live stream payloads from Streamed (not always documented). */
  viewers?: number;
}

// ── App state types ──

export type Category = 'live' | 'all' | 'today' | 'popular';
export type MultiviewLayout = '1x2' | '2x2';
export type LogLevel = 'debug' | 'warn' | 'error' | 'none';

export interface MultiviewSlot {
  failedEmbeds: string[];
  /** Shown instead of the picture. */
  playbackError?: string;
  /** Put here before the match started, and not played yet: it is tried again every minute. */
  waiting?: boolean;
  match: APIMatch;
  sourceName: string;
  streamIndex: number;
  stream?: Stream;
  streams: Stream[];
  loading: boolean;
}

export interface AppState {
  currentCategory: Category;
  currentSport: string;
  /** The whole merged catalog; each view narrows it for itself. */
  allMatches: APIMatch[];
  /** When `allMatches` last came from the server; 0 until the first load. */
  matchesLoadedAt: number;
  /** The last attempt to load brought nothing, so `allMatches` is old or empty. */
  loadFailed: boolean;
  /** Providers that are not answering, so `allMatches` lacks what they list. */
  missingProviders: string[];
  sports: Sport[];
  searchQuery: string;
  currentMatch: APIMatch | null;
  selectedStream: Stream | null;
  activeSourceIndex: number;

  multiviewLayout: MultiviewLayout;
  multiviewSlots: (MultiviewSlot | null)[];
  multiviewActiveSlot: number;
  multiviewSidebarOpen: boolean;
  multiviewSearchQuery: string;
  multiviewSportFilter: string;
}

// ── Saved multiview state (from localStorage) ──

export interface SavedSlotData {
  matchId: string;
  sourceName: string;
  streamIndex: number;
}

export interface SavedMultiviewState {
  layout: MultiviewLayout;
  slots: (SavedSlotData | null)[];
}

// ── Sport emoji map ──

export type SportEmojiMap = Record<string, string>;
