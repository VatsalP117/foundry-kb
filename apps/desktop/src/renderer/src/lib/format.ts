import type { ConceptKind, ConceptSummary, Maturity, SourceType } from '../../../shared/api';

export interface StatusMeta {
  label: string;
  color: string;
  bg: string;
  pct: number;
}

/**
 * Mirror of the mockup's stabilityMeta(). `pct` drives the freshness bar: the share
 * of the weakest drill's FSRS interval still remaining (0 = due now).
 */
export function statusMeta(c: Pick<ConceptSummary, 'status' | 'freshness'>): StatusMeta {
  const pct = c.freshness ?? 0;
  switch (c.status) {
    case 'reference':
      return { label: 'REFERENCE', color: 'var(--kb-blue)', bg: 'var(--kb-blue-soft)', pct: 100 };
    case 'new':
      return { label: 'NEW', color: 'var(--kb-blue)', bg: 'var(--kb-blue-soft)', pct };
    case 'decaying':
      return { label: 'DECAYING', color: 'var(--kb-accent)', bg: 'var(--kb-accent-soft)', pct };
    case 'cooling':
      return { label: 'COOLING', color: 'var(--kb-amber)', bg: 'var(--kb-amber-soft)', pct };
    default:
      return { label: 'FRESH', color: 'var(--kb-green)', bg: 'var(--kb-green-soft)', pct };
  }
}

export const KIND_LABEL: Record<ConceptKind, string> = {
  'mental-model': 'Mental Model',
  architecture: 'Architecture',
  reference: 'Reference'
};

export const MATURITY_STAGES: Maturity[] = ['captured', 'synthesized', 'retained', 'applied'];
export const capitalize = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

export const SOURCE_TYPE_LABEL: Record<SourceType, string> = { html: 'HTML', url: 'URL', chat: 'CHAT', text: 'TEXT' };

const DAY = 86_400_000;

export function nextReviewLabel(c: Pick<ConceptSummary, 'nextDue' | 'dueNow'>, now = Date.now()): string {
  if (!c.nextDue) return '—';
  if (c.dueNow) return 'Due today';
  const days = Math.ceil((new Date(c.nextDue).getTime() - now) / DAY);
  return days <= 1 ? 'Due tomorrow' : `In ${days} days`;
}

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = now - new Date(iso).getTime();
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < DAY) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)}d ago`;
  return iso.slice(0, 10);
}

export const shortDate = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : '');

export function domainMatches(c: Pick<ConceptSummary, 'domain' | 'secondaryDomains'>, filter: string): boolean {
  return filter === 'ALL' || c.domain === filter || c.secondaryDomains.includes(filter);
}

/** Display names for MCP agents recorded in mcp_activity. */
export function agentLabel(agent: string): string {
  const map: Record<string, string> = {
    'claude-code': 'Claude Code',
    claude: 'Claude',
    antigravity: 'Antigravity',
    app: 'Foundry App'
  };
  return map[agent] ?? agent;
}
