import { useEffect, useState, type ReactNode } from 'react';
import type { AppPrefs, UpdateState, ProfileDraft, ProviderPreset, ProviderProfile, RebuildIndexUiResult, SettingsInfo, TestConnectionUiResult } from '../../../shared/api';
import { ClearSamples } from '../components/ClearSamples';
import { api } from '../lib/api';
import { shortcutLabel } from '../lib/format';
import { useApp } from '../store/app';

const PRESET_ORDER: ProviderPreset[] = ['openai', 'openrouter', 'opencode-go', 'ollama', 'lmstudio', 'custom', 'claude-cli'];

const inputStyle = { background: 'var(--kb-bg)', borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' };

function Section(props: { code: string; title: string; note?: string; children: ReactNode; testId?: string }) {
  return (
    <section className="kb-card rounded-xl p-5 space-y-4" data-testid={props.testId}>
      <div>
        <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-text-3)' }}>
          {props.code} // {props.title}
        </div>
        {props.note && (
          <p className="text-xs mt-1" style={{ color: 'var(--kb-text-3)' }}>
            {props.note}
          </p>
        )}
      </div>
      {props.children}
    </section>
  );
}

function Field(props: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block space-y-1">
      <span className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
        {props.label}
      </span>
      {props.children}
      {props.hint && (
        <span className="block text-[11px]" style={{ color: 'var(--kb-text-3)' }}>
          {props.hint}
        </span>
      )}
    </label>
  );
}

function CopyBlock(props: { label: string; hint: string; text: string; testId: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="kb-mono text-xs" style={{ color: 'var(--kb-text)' }}>
          {props.label}
        </span>
        <button
          type="button"
          data-testid={props.testId}
          onClick={() => {
            void api.copyToClipboard(props.text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="kb-mono text-xs px-2 py-0.5 rounded border kb-interactive"
          style={{ borderColor: copied ? 'var(--kb-green)' : 'var(--kb-border)', color: copied ? 'var(--kb-green)' : 'var(--kb-text-2)' }}
        >
          {copied ? '✓ COPIED' : 'COPY'}
        </button>
      </div>
      <pre className="kb-card-2 rounded-md p-3 kb-mono text-[11px] whitespace-pre-wrap break-all" style={{ color: 'var(--kb-text-2)' }}>
        {props.text}
      </pre>
      <div className="text-[11px]" style={{ color: 'var(--kb-text-3)' }}>
        {props.hint}
      </div>
    </div>
  );
}

function draftFrom(p: ProviderProfile): ProfileDraft {
  return {
    id: p.id,
    name: p.name,
    preset: p.preset,
    baseURL: p.baseURL,
    chatModel: p.chatModel,
    embeddingModel: p.embeddingModel,
    headers: p.headers,
    ...(p.cliPath ? { cliPath: p.cliPath } : {})
  };
}

const headersToText = (h: Record<string, string>): string =>
  Object.entries(h)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
const textToHeaders = (t: string): Record<string, string> =>
  Object.fromEntries(
    t
      .split('\n')
      .map((l) => /^\s*([^:\s]+)\s*:\s*(.*)$/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => [m[1]!, m[2]!.trim()])
  );

/** Provider editor: presets, base URL, Keychain key, /v1/models discovery, Test Connection. */
function ProfileEditor(props: { info: SettingsInfo; initial: ProfileDraft; hasKey: boolean; onDone: () => void }) {
  const { info } = props;
  const [draft, setDraft] = useState<ProfileDraft>(props.initial);
  const [headersText, setHeadersText] = useState(headersToText(props.initial.headers));
  const [apiKey, setApiKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState<'fetch' | 'test' | 'save' | null>(null);
  const preset = info.presets[draft.preset];
  const isCli = draft.preset === 'claude-cli';

  const current = (): ProfileDraft => ({ ...draft, headers: textToHeaders(headersText) });
  const keyArg = (): string | undefined => (removeKey ? '' : apiKey ? apiKey : undefined);

  async function fetchModels(): Promise<void> {
    setBusy('fetch');
    const res = await api.settings.fetchModels(current(), apiKey || undefined);
    setBusy(null);
    if (res.ok) {
      setModels(res.models ?? []);
      setStatus({ tone: 'ok', text: `${res.models?.length ?? 0} models from ${draft.baseURL || 'provider'}/models` });
    } else setStatus({ tone: 'err', text: res.error ?? 'failed' });
  }

  async function test(): Promise<void> {
    setBusy('test');
    const res: TestConnectionUiResult = await api.settings.test(current(), apiKey || undefined);
    setBusy(null);
    setStatus(
      res.ok
        ? {
            tone: 'ok',
            text: `CONNECTED · ${res.latencyMs}ms${res.reply ? ` · chat replied "${res.reply.slice(0, 40)}"` : ''}${res.embeddingDims ? ` · embeddings ${res.embeddingDims}-d` : ''}`
          }
        : { tone: 'err', text: `FAILED · ${res.error ?? 'unknown error'}` }
    );
    if (res.models?.length) setModels(res.models);
  }

  async function save(): Promise<void> {
    setBusy('save');
    const res = await api.settings.saveProfile(current(), keyArg());
    setBusy(null);
    if (res.ok) props.onDone();
    else setStatus({ tone: 'err', text: res.error ?? 'failed' });
  }

  const modelInput = (field: 'chatModel' | 'embeddingModel', placeholder: string, testId: string) => (
    <>
      <input
        list={`models-${field}`}
        data-testid={testId}
        value={draft[field]}
        onChange={(e) => setDraft({ ...draft, [field]: e.target.value })}
        placeholder={placeholder}
        className="w-full px-2.5 py-1.5 rounded border kb-mono text-xs outline-none"
        style={inputStyle}
      />
      <datalist id={`models-${field}`}>
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
    </>
  );

  return (
    <div className="kb-card-2 rounded-lg p-4 space-y-3" data-testid="profile-editor">
      <div className="flex items-center justify-between">
        <span className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
          {draft.id ? 'EDIT' : 'NEW'} PROFILE · {preset.label.toUpperCase()}
        </span>
        <span className="kb-mono text-[11px]" style={{ color: 'var(--kb-text-3)' }}>
          {preset.requiresKey ? 'API KEY REQUIRED' : isCli ? 'USES LOCAL `claude` LOGIN' : 'KEY OPTIONAL'}
        </span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <Field label="Name">
          <input data-testid="profile-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className="w-full px-2.5 py-1.5 rounded border text-sm outline-none" style={inputStyle} />
        </Field>
        {isCli ? (
          <Field label="claude binary" hint="Leave empty to use `claude` from PATH. Runs `claude -p --output-format json`.">
            <input value={draft.cliPath ?? ''} onChange={(e) => setDraft({ ...draft, cliPath: e.target.value })} placeholder="claude" className="w-full px-2.5 py-1.5 rounded border kb-mono text-xs outline-none" style={inputStyle} />
          </Field>
        ) : (
          <Field label="Base URL" hint="Any OpenAI-compatible endpoint (…/v1).">
            <input data-testid="profile-baseurl" value={draft.baseURL} onChange={(e) => setDraft({ ...draft, baseURL: e.target.value })} placeholder="https://…/v1" className="w-full px-2.5 py-1.5 rounded border kb-mono text-xs outline-none" style={inputStyle} />
          </Field>
        )}
        {!isCli && (
          <Field
            label="API key"
            hint={
              info.secrets.available
                ? `Encrypted with ${info.secrets.backend === 'keychain' ? 'the macOS Keychain' : `OS secure storage (${info.secrets.backend})`} — never written to the vault.`
                : 'OS secure storage unavailable — keys cannot be saved on this machine.'
            }
          >
            <input
              type="password"
              data-testid="profile-key"
              value={apiKey}
              disabled={removeKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={props.hasKey ? '•••••••• stored — type to replace' : preset.requiresKey ? 'sk-…' : 'optional'}
              className="w-full px-2.5 py-1.5 rounded border kb-mono text-xs outline-none disabled:opacity-50"
              style={inputStyle}
            />
            {props.hasKey && (
              <span className="flex items-center gap-1.5 text-[11px] pt-1" style={{ color: 'var(--kb-text-3)' }}>
                <input type="checkbox" checked={removeKey} onChange={(e) => setRemoveKey(e.target.checked)} /> Remove stored key
              </span>
            )}
          </Field>
        )}
        {!isCli && (
          <Field label="Extra headers" hint="One per line, e.g. HTTP-Referer: https://example.com (non-secret).">
            <textarea rows={2} value={headersText} onChange={(e) => setHeadersText(e.target.value)} className="w-full px-2.5 py-1.5 rounded border kb-mono text-xs outline-none resize-none" style={inputStyle} />
          </Field>
        )}
        <Field label="Chat / synthesis model">{modelInput('chatModel', preset.chatModel || 'pick after Fetch Models', 'profile-chat-model')}</Field>
        {!isCli && <Field label="Embedding model" hint="Optional — empty means BM25-only search for this profile.">{modelInput('embeddingModel', preset.embeddingModel || 'optional', 'profile-embed-model')}</Field>}
      </div>

      {status && (
        <div className="kb-mono text-xs" data-testid="profile-status" style={{ color: status.tone === 'ok' ? 'var(--kb-green)' : status.tone === 'err' ? 'var(--kb-accent)' : 'var(--kb-text-3)' }}>
          {status.text}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex gap-2">
          {!isCli && (
            <button type="button" data-testid="profile-fetch" disabled={busy !== null} onClick={() => void fetchModels()} className="kb-mono text-xs px-3 py-1.5 rounded border kb-interactive disabled:opacity-50" style={{ borderColor: 'var(--kb-border-strong)' }}>
              {busy === 'fetch' ? 'FETCHING…' : 'FETCH MODELS'}
            </button>
          )}
          <button type="button" data-testid="profile-test" disabled={busy !== null} onClick={() => void test()} className="kb-mono text-xs px-3 py-1.5 rounded border kb-interactive disabled:opacity-50" style={{ borderColor: 'var(--kb-border-strong)' }}>
            {busy === 'test' ? 'TESTING…' : 'TEST CONNECTION'}
          </button>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={props.onDone} className="kb-mono text-xs px-3 py-1.5 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}>
            CANCEL
          </button>
          <button type="button" data-testid="profile-save" disabled={busy !== null} onClick={() => void save()} className="kb-mono text-xs px-4 py-1.5 rounded font-semibold disabled:opacity-50" style={{ background: 'var(--kb-accent)', color: '#09090b' }}>
            {busy === 'save' ? 'SAVING…' : 'SAVE PROFILE'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 06 // SETTINGS */
export function SettingsView() {
  const refreshApp = useApp((s) => s.refresh);
  const revealInFinder = (): void => void api.revealInFinder('.');
  const [info, setInfo] = useState<SettingsInfo | null>(null);
  const [editing, setEditing] = useState<{ draft: ProfileDraft; hasKey: boolean } | null>(null);
  const [picking, setPicking] = useState(false);
  const [rebuild, setRebuild] = useState<RebuildIndexUiResult | 'running' | null>(null);

  const load = async (): Promise<void> => setInfo(await api.settings.get());
  useEffect(() => {
    void load();
  }, []);

  if (!info) {
    return (
      <div className="max-w-4xl mx-auto kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }} data-testid="settings-view">
        Loading settings…
      </div>
    );
  }

  const startNew = (preset: ProviderPreset): void => {
    const d = info.presets[preset];
    setEditing({
      draft: { name: d.label, preset, baseURL: d.baseURL, chatModel: d.chatModel, embeddingModel: d.embeddingModel, headers: d.defaultHeaders ?? {} },
      hasKey: false
    });
  };
  const afterChange = async (): Promise<void> => {
    setEditing(null);
    await load();
    await refreshApp();
  };
  const setActive = async (chat: string | null, embedding: string | null): Promise<void> => {
    await api.settings.setActive(chat, embedding);
    await afterChange();
  };

  const selectStyle = { ...inputStyle } as const;

  return (
    <div className="max-w-4xl mx-auto space-y-5" data-testid="settings-view">
      <div>
        <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
          SETTINGS
        </div>
        <h1 className="text-xl font-semibold tracking-tight mt-1">Settings</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--kb-text-2)' }}>
            Your AI model, reminders and where your library lives. Everything is stored as plain Markdown files on this Mac.
          </p>
      </div>

      <Section
        code="1"
        title="AI MODEL"
        note="Turns what you save into topic summaries and review questions, checks your review answers and powers Ask. Works with any OpenAI-compatible service (OpenAI, OpenRouter, Ollama, LM Studio, …) or the local Claude CLI. Keys stay in the macOS Keychain, never in your library."
        testId="settings-providers"
      >
        {info.envOverride && (
          <div className="kb-accent-card rounded-lg px-3 py-2 kb-mono text-xs" style={{ color: 'var(--kb-accent)' }} data-testid="env-override">
            ENV OVERRIDE ACTIVE ({info.envOverride}) — the app uses FOUNDRY_LLM_* until you unset them.
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Chat / synthesis profile">
            <select
              data-testid="active-chat"
              value={info.activeChatProfileId ?? ''}
              onChange={(e) => void setActive(e.target.value || null, info.activeEmbeddingProfileId)}
              className="w-full px-2.5 py-1.5 rounded border kb-mono text-xs outline-none"
              style={selectStyle}
            >
              <option value="">None — capture-only ingest</option>
              {info.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.chatModel || '(no model)'}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Embedding profile">
            <select
              data-testid="active-embed"
              value={info.activeEmbeddingProfileId ?? ''}
              onChange={(e) => void setActive(info.activeChatProfileId, e.target.value || null)}
              className="w-full px-2.5 py-1.5 rounded border kb-mono text-xs outline-none"
              style={selectStyle}
            >
              <option value="">None — BM25 keyword search only</option>
              {info.providers
                .filter((p) => p.embeddingModel)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.embeddingModel}
                  </option>
                ))}
            </select>
          </Field>
        </div>

        <div className="space-y-2">
          {info.providers.length === 0 && !editing && (
            <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
              No providers yet — add one below.
            </div>
          )}
          {info.providers.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5" style={{ borderColor: 'var(--kb-border)' }} data-profile={p.id}>
              <div className="min-w-0">
                <div className="text-sm font-semibold flex items-center gap-2">
                  {p.name}
                  {info.activeChatProfileId === p.id && (
                    <span className="kb-mono text-[10px] px-1.5 py-0.5 rounded" style={{ background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)' }}>
                      CHAT
                    </span>
                  )}
                  {info.activeEmbeddingProfileId === p.id && (
                    <span className="kb-mono text-[10px] px-1.5 py-0.5 rounded" style={{ background: 'var(--kb-blue-soft)', color: 'var(--kb-blue)' }}>
                      EMBED
                    </span>
                  )}
                </div>
                <div className="kb-mono text-xs truncate" style={{ color: 'var(--kb-text-3)' }}>
                  {info.presets[p.preset].label} · {p.preset === 'claude-cli' ? p.cliPath || 'claude' : p.baseURL} · {p.chatModel || '—'}
                  {p.embeddingModel ? ` / ${p.embeddingModel}` : ''} · {p.hasApiKey ? '🔒 KEY STORED' : 'NO KEY'}
                </div>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setEditing({ draft: draftFrom(p), hasKey: p.hasApiKey })} className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border)' }}>
                  EDIT
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirm(`Delete provider "${p.name}" and its stored key?`)) void api.settings.deleteProfile(p.id).then(afterChange);
                  }}
                  className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive"
                  style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}
                >
                  DELETE
                </button>
              </div>
            </div>
          ))}
        </div>

        {editing ? (
          <ProfileEditor key={editing.draft.id ?? editing.draft.preset} info={info} initial={editing.draft} hasKey={editing.hasKey} onDone={() => void afterChange()} />
        ) : (
          <div className="space-y-2">
            <div className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
              + ADD PROVIDER FROM PRESET
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              {PRESET_ORDER.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  data-preset={preset}
                  onClick={() => startNew(preset)}
                  className="text-left rounded-lg border px-3 py-2 kb-interactive"
                  style={{ borderColor: 'var(--kb-border)' }}
                >
                  <div className="text-xs font-semibold">{info.presets[preset].label}</div>
                  <div className="kb-mono text-[11px] truncate" style={{ color: 'var(--kb-text-3)' }}>
                    {info.presets[preset].baseURL || (preset === 'claude-cli' ? 'claude -p' : 'your URL')}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </Section>

      <HabitsSection />

      <Section
        code="3"
        title="CONNECT YOUR AI ASSISTANTS (MCP)"
        note="Optional. Lets Claude Code, Claude Desktop or Antigravity look things up in your library and save chats to it (“save this to my KB”). Their activity shows on the Progress page."
        testId="settings-mcp"
      >
        <CopyBlock label="CLAUDE CODE" hint="Run once in a terminal." text={info.mcp.claudeCode} testId="copy-claude-code" />
        <CopyBlock
          label="CLAUDE DESKTOP"
          hint="Merge into ~/Library/Application Support/Claude/claude_desktop_config.json, then restart Claude Desktop."
          text={info.mcp.json}
          testId="copy-claude-desktop"
        />
        <CopyBlock label="ANTIGRAVITY" hint="Agent panel → MCP Servers → Manage → View raw config, then merge into mcpServers." text={info.mcp.json} testId="copy-antigravity" />
        <p className="text-[11px]" style={{ color: 'var(--kb-text-3)' }}>
          {info.mcp.packaged
            ? 'Uses the app binary as Node (ELECTRON_RUN_AS_NODE), so no separate Node.js install is needed.'
            : 'Development build: requires `pnpm build` so packages/mcp-server/dist exists.'}{' '}
          Keys stored here are not readable by the MCP server: host AIs pass their own synthesis, or add FOUNDRY_LLM_* to the env block.
        </p>
      </Section>

      <Section code="4" title="YOUR LIBRARY FILES" note="Everything is plain Markdown in a Git repository you own. The search index is rebuilt from those files whenever needed.">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="kb-mono text-sm truncate" data-testid="settings-vault-path">
              {info.vaultDisplay}
            </div>
            <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
              GIT: {info.git.isRepo ? `${info.git.branch ?? 'HEAD'} · ${info.git.clean ? 'clean' : `${info.git.modified.length} uncommitted`}` : 'not a repository'}
              {info.vaultFromEnv ? ' · SET BY FOUNDRY_VAULT_PATH' : ''}
            </div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              data-testid="rebuild-index"
              disabled={rebuild === 'running'}
              title="Drop the SQLite index and rebuild it from the Markdown files and .foundry/fsrs-state.json"
              onClick={() => {
                setRebuild('running');
                void api.settings.rebuildIndex().then(async (r) => {
                  setRebuild(r);
                  await load();
                  await refreshApp();
                });
              }}
              className="kb-mono text-xs px-3 py-1.5 rounded border kb-interactive disabled:opacity-50 flex items-center gap-2"
              style={{ borderColor: 'var(--kb-border-strong)' }}
            >
              {rebuild === 'running' && <span className="kb-pulse inline-block w-1.5 h-1.5 rounded-full" style={{ background: 'var(--kb-accent)' }} />}
              {rebuild === 'running' ? 'REBUILDING…' : 'REBUILD INDEX'}
            </button>
            <button type="button" onClick={revealInFinder} className="kb-mono text-xs px-3 py-1.5 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border-strong)' }}>
              {window.foundry.platform === 'darwin' ? 'REVEAL IN FINDER' : 'SHOW FOLDER'}
            </button>
            <button
              type="button"
              disabled={info.vaultFromEnv || picking}
              title={info.vaultFromEnv ? 'Unset FOUNDRY_VAULT_PATH to choose a folder here' : 'Choose another folder; the app restarts on it'}
              onClick={() => {
                setPicking(true);
                void api.settings.chooseVault().finally(() => setPicking(false));
              }}
              className="kb-mono text-xs px-3 py-1.5 rounded border kb-interactive disabled:opacity-40"
              style={{ borderColor: 'var(--kb-border-strong)' }}
            >
              CHANGE FOLDER…
            </button>
          </div>
        </div>
        {rebuild && rebuild !== 'running' && (
          <div className="kb-mono text-xs space-y-1" data-testid="rebuild-result">
            {rebuild.ok ? (
              <div style={{ color: rebuild.errors?.length ? 'var(--kb-amber)' : 'var(--kb-green)' }}>
                ✓ RE-INDEXED {rebuild.indexed} FILES IN {rebuild.durationMs}ms
                {rebuild.embedded !== null && rebuild.embedded !== undefined ? ` · ${rebuild.embedded} EMBEDDED` : ' · NO EMBEDDER (BM25 ONLY)'}
                {rebuild.orphanEmbeddingsRemoved ? ` · ${rebuild.orphanEmbeddingsRemoved} STALE VECTORS PRUNED` : ''}
                {rebuild.errors?.length ? ` · ${rebuild.errors.length} FILE ERROR${rebuild.errors.length === 1 ? '' : 'S'}` : ''}
              </div>
            ) : (
              <div style={{ color: 'var(--kb-accent)' }}>REBUILD FAILED · {rebuild.error}</div>
            )}
            {rebuild.embedError && <div style={{ color: 'var(--kb-amber)' }}>Embedding skipped: {rebuild.embedError}</div>}
            {rebuild.errors?.map((e) => (
              <div key={e.path} style={{ color: 'var(--kb-text-3)' }}>
                {e.path}: {e.message}
              </div>
            ))}
          </div>
        )}
        <p className="text-[11px]" style={{ color: 'var(--kb-text-3)' }}>
          Rebuild index drops everything derived from Markdown and re-reads the vault; review history comes back from
          .foundry/fsrs-state.json, and unchanged text is not re-embedded.
        </p>
        <ClearSamples variant="inline" />
      </Section>

      <UpdatesSection />
    </div>
  );
}

/** Reminders + global capture: the parts of the habit loop that live outside the window. */
function HabitsSection() {
  const [prefs, setPrefs] = useState<AppPrefs | null>(null);
  const [shortcut, setShortcut] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.prefs.get().then((p) => {
      setPrefs(p);
      setShortcut(p.captureShortcut);
    });
  }, []);

  const update = async (patch: Partial<Omit<AppPrefs, 'captureShortcutActive'>>): Promise<void> => {
    try {
      const next = await api.prefs.set(patch);
      setPrefs(next);
      setShortcut(next.captureShortcut);
      setError(null);
    } catch (err) {
      setError((err as Error).message.replace(/^Error invoking remote method '[^']+': /, ''));
    }
  };

  return (
    <Section code="2" title="REMINDERS & QUICK SAVE" note="Small nudges that keep the habit going without you having to remember the app." testId="settings-habits">
      {!prefs ? (
        <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
          Loading…
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm">Daily review reminder</div>
              <div className="text-xs" style={{ color: 'var(--kb-text-3)' }}>
                One quiet notification a day when cards are waiting, plus a count on the Dock icon.
              </div>
            </div>
            <div className="flex items-center gap-2">
              <select
                data-testid="reminder-hour"
                value={prefs.reminderHour}
                disabled={!prefs.reminderEnabled}
                onChange={(e) => void update({ reminderHour: Number(e.target.value) })}
                className="px-2 py-1.5 rounded border kb-mono text-xs outline-none disabled:opacity-40"
                style={inputStyle}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    after {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="reminder-toggle"
                onClick={() => void update({ reminderEnabled: !prefs.reminderEnabled })}
                className="kb-mono text-xs px-3 py-1.5 rounded border font-semibold"
                style={
                  prefs.reminderEnabled
                    ? { background: 'var(--kb-accent)', borderColor: 'var(--kb-accent)', color: '#09090b' }
                    : { borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text-2)' }
                }
              >
                {prefs.reminderEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t" style={{ borderColor: 'var(--kb-border)' }}>
            <div className="min-w-0">
              <div className="text-sm">
                Save from any app{' '}
                <span className="kb-mono" style={{ color: 'var(--kb-accent)' }}>
                  {shortcutLabel(prefs.captureShortcut)}
                </span>
              </div>
              <div className="text-xs" style={{ color: prefs.captureShortcutActive ? 'var(--kb-text-3)' : 'var(--kb-amber)' }} data-testid="capture-status">
                {prefs.captureShortcutActive
                  ? 'Copy a link or some text anywhere, press the shortcut, and it opens here ready to save.'
                  : 'This shortcut couldn’t be registered (another app may use it). Try a different one.'}
              </div>
            </div>
            <input
              data-testid="capture-shortcut"
              value={shortcut}
              onChange={(e) => setShortcut(e.target.value)}
              onBlur={() => shortcut.trim() && shortcut !== prefs.captureShortcut && void update({ captureShortcut: shortcut.trim() })}
              className="px-2.5 py-1.5 rounded border kb-mono text-xs outline-none w-64"
              style={inputStyle}
              title="Electron accelerator, e.g. CommandOrControl+Shift+S"
            />
          </div>
          {error && (
            <div className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
              {error}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

const fmtSize = (bytes: number | null | undefined): string => (bytes ? `${(bytes / 1_048_576).toFixed(0)} MB` : '');

const STATUS_TEXT: Record<UpdateState['status'], string> = {
  idle: 'Not checked yet.',
  checking: 'Checking…',
  'up-to-date': 'You’re up to date.',
  available: 'A new version is available.',
  downloading: 'Downloading…',
  verifying: 'Verifying the download…',
  ready: 'Downloaded and ready — restart to finish updating.',
  error: 'Something went wrong.'
};

/** Version, update status and the one button that matters right now. */
function UpdatesSection() {
  const update = useApp((s) => s.update);
  const [installError, setInstallError] = useState<string | null>(null);
  if (!update) return null;
  const u = update;
  const busy = u.status === 'checking' || u.status === 'downloading' || u.status === 'verifying';
  const btn = (label: string, onClick: () => void, primary: boolean, testId: string, disabled = false) => (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className="kb-mono text-xs px-3 py-1.5 rounded border font-semibold disabled:opacity-40"
      style={primary ? { background: 'var(--kb-accent)', borderColor: 'var(--kb-accent)', color: '#09090b' } : { borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text-2)' }}
    >
      {label}
    </button>
  );

  return (
    <Section code="5" title="UPDATES" note="New versions come from the project’s GitHub Releases. Your library is never touched by an update." testId="settings-updates">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="text-sm">
            Foundry KB <span className="kb-mono">v{u.currentVersion}</span>
            {u.latestVersion && u.status !== 'up-to-date' && (
              <>
                {' '}
                → <span className="kb-mono" style={{ color: 'var(--kb-accent)' }}>v{u.latestVersion}</span>
              </>
            )}
          </div>
          <div className="text-xs" data-testid="update-status" data-status={u.status} style={{ color: u.status === 'error' ? 'var(--kb-accent)' : 'var(--kb-text-3)' }}>
            {u.status === 'error' && u.error ? u.error : STATUS_TEXT[u.status]}
            {u.status === 'downloading' && u.progress != null ? ` ${u.progress}%${u.downloadSize ? ` of ${fmtSize(u.downloadSize)}` : ''}` : ''}
            {u.lastCheckedAt && (u.status === 'up-to-date' || u.status === 'idle') ? ` Last checked ${new Date(u.lastCheckedAt).toLocaleString()}.` : ''}
          </div>
          {!u.canInstall && u.blocker && (
            <div className="text-xs" style={{ color: 'var(--kb-amber)' }} data-testid="update-blocker">
              {u.blocker}
            </div>
          )}
          {installError && (
            <div className="text-xs" style={{ color: 'var(--kb-accent)' }}>
              {installError}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {u.status === 'ready'
            ? btn('RESTART TO UPDATE', () => void window.foundry.update.install().then((r) => setInstallError(r.ok ? null : (r.error ?? 'install failed'))), true, 'update-install', !u.canInstall)
            : u.status === 'available' && !u.autoUpdate
              ? btn(`DOWNLOAD${u.downloadSize ? ` (${fmtSize(u.downloadSize)})` : ''}`, () => void window.foundry.update.download(), true, 'update-download')
              : null}
          {btn(u.status === 'checking' ? 'CHECKING…' : 'CHECK NOW', () => void window.foundry.update.check(), false, 'update-check', busy)}
        </div>
      </div>

      {u.downloadSize != null && u.status === 'downloading' && (
        <div className="h-1 rounded-full overflow-hidden" style={{ background: 'var(--kb-surface-2)' }}>
          <div className="h-full" style={{ width: `${u.progress ?? 0}%`, background: 'var(--kb-accent)' }} />
        </div>
      )}

      {u.notes && u.status !== 'up-to-date' && (
        <details className="kb-card-2 rounded-lg p-3 text-xs" data-testid="update-notes">
          <summary className="cursor-pointer kb-mono" style={{ color: 'var(--kb-text-2)' }}>
            WHAT’S NEW IN v{u.latestVersion}
          </summary>
          <pre className="whitespace-pre-wrap mt-2 leading-relaxed" style={{ color: 'var(--kb-text-2)', fontFamily: 'inherit' }}>
            {u.notes}
          </pre>
          {u.releaseUrl && (
            <a href={u.releaseUrl} target="_blank" rel="noreferrer" className="underline kb-mono" style={{ color: 'var(--kb-accent)' }}>
              Release page ↗
            </a>
          )}
        </details>
      )}

      <label className="flex items-center gap-2 text-xs cursor-pointer pt-3 border-t" style={{ color: 'var(--kb-text-2)', borderColor: 'var(--kb-border)' }}>
        <input type="checkbox" data-testid="update-auto" checked={u.autoUpdate} onChange={(e) => void window.foundry.update.setAuto(e.target.checked)} />
        Check for updates automatically and download them in the background (you choose when to restart)
      </label>
    </Section>
  );
}
