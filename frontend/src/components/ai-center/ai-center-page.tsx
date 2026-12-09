'use client';
import { useMessages, useScreen } from '@/i18n/provider';
import { useEffect, useRef, useState } from 'react';
import { BrainCircuit, Database, MessagesSquare } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import type { Config, Dataset } from './types';
import { aiGet, ErrorBox, messageOf } from './shared';
import { DataPanel } from './data-panel';
import { TrainingPanel } from './training-panel';
import { ChatPanel } from './chat-panel';
import './ai-center.css';

type AiTab = 'chat' | 'data';
/**
 * The Training data tab is hidden by default. A hidden switch shows or hides it: click the
 * Business assistant tab 10 times in a row (each click within 1.5 s of the previous one).
 * The choice is remembered in this browser only; nothing is sent to the backend.
 */
const TRAINING_TAB_STORAGE_KEY = 'retailsense.aiCenter.trainingTabVisible';
const TOGGLE_CLICKS = 10;
const TOGGLE_CLICK_GAP_MS = 1500;
function readTrainingTabVisible() {
  try {
    return window.localStorage.getItem(TRAINING_TAB_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}
function writeTrainingTabVisible(visible: boolean) {
  try {
    if (visible) window.localStorage.setItem(TRAINING_TAB_STORAGE_KEY, '1');
    else window.localStorage.removeItem(TRAINING_TAB_STORAGE_KEY);
  } catch {
    /* storage unavailable: the switch still works for this page view */
  }
}
const isDataHash = (hash: string) => hash === '#ai-data' || hash === '#ai-training';
/** #ai-chat (default) opens the assistant; #ai-data / #ai-training open the training tab when it is shown. */
function tabFromHash(hash: string, dataVisible: boolean): AiTab {
  return dataVisible && isDataHash(hash) ? 'data' : 'chat';
}

function Workspace({ user }: { user: NonNullable<ReturnType<typeof useAuth>['user']> }) {
  const { t } = usePageCopy();
  const { vi } = useMessages();
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState('');
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [tab, setTab] = useState<AiTab>('chat');
  const [dataVisible, setDataVisible] = useState(false);
  const dataVisibleRef = useRef(false);
  const secretClicks = useRef({ count: 0, last: 0 });
  useEffect(() => {
    let cancelled = false;
    void aiGet<Config>('/config')
      .then((value) => {
        if (!cancelled) setConfig(value);
      })
      .catch((e) => {
        if (!cancelled) setError(messageOf(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // Deep links keep working: the URL hash selects the tab on load and on later hash changes.
  useEffect(() => {
    const sync = () => {
      const hash = window.location.hash;
      // While the training tab is hidden, its deep links fall back to the assistant.
      if (!dataVisibleRef.current && isDataHash(hash))
        window.history.replaceState(window.history.state, '', '#ai-chat');
      setTab(tabFromHash(hash, dataVisibleRef.current));
    };
    const init = () => {
      dataVisibleRef.current = readTrainingTabVisible();
      setDataVisible(dataVisibleRef.current);
      sync();
    };
    init();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  function select(next: AiTab, anchor = next === 'chat' ? 'ai-chat' : 'ai-data') {
    setTab(next);
    // Same page, no navigation and no extra history entry; both panels stay mounted.
    window.history.replaceState(window.history.state, '', `#${anchor}`);
  }
  /** `now` is the click event's timestamp (ms), so render stays pure. */
  function countSecretClick(now: number) {
    const clicks = secretClicks.current;
    clicks.count = now - clicks.last <= TOGGLE_CLICK_GAP_MS ? clicks.count + 1 : 1;
    clicks.last = now;
    if (clicks.count < TOGGLE_CLICKS) return;
    clicks.count = 0;
    const next = !dataVisibleRef.current;
    dataVisibleRef.current = next;
    setDataVisible(next);
    writeTrainingTabVisible(next);
  }
  function openTraining() {
    select('data', 'ai-training');
    requestAnimationFrame(() =>
      document
        .getElementById('ai-training')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    );
  }
  const tabs = [
    { key: 'chat' as const, anchor: 'ai-chat', label: t.businessAssistant, icon: MessagesSquare },
    { key: 'data' as const, anchor: 'ai-data', label: t.trainingData, icon: Database },
  ].filter(({ key }) => key === 'chat' || dataVisible);
  return (
    <div className="page-content ai-page">
      <header className="ai-header">
        <div className="ai-title">
          <span className="ai-title-icon">
            <BrainCircuit size={25} aria-hidden="true" />
          </span>
          <div>
            <h1>{vi.sections['ai-center'].label}</h1>
          </div>
        </div>
      </header>
      <nav className="ai-workspace-nav" role="tablist" aria-label={t.aiCenterSections}>
        {tabs.map(({ key, anchor, label, icon: Icon }) => (
          <a
            key={key}
            href={`#${anchor}`}
            role="tab"
            id={`ai-tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`ai-panel-${key}`}
            tabIndex={tab === key ? 0 : -1}
            onClick={(event) => {
              event.preventDefault();
              select(key);
              if (key === 'chat') countSecretClick(event.timeStamp);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
              if (!dataVisible) return;
              event.preventDefault();
              const next = key === 'chat' ? 'data' : 'chat';
              select(next);
              document.getElementById(`ai-tab-${next}`)?.focus();
            }}
          >
            <Icon size={15} aria-hidden="true" />
            {label}
          </a>
        ))}
      </nav>
      <ErrorBox error={error} />
      {config ? (
        <>
          {/* Panels stay mounted while hidden: conversation, draft question, pending replies and
              loaded model data survive tab switches without new API calls. */}
          <div role="tabpanel" id="ai-panel-chat" aria-labelledby="ai-tab-chat" hidden={tab !== 'chat'}>
            <div id="ai-chat">
              <ChatPanel user={user} config={config} />
            </div>
          </div>
          {/* The training tab is only mounted while shown, so a hidden tab makes no API calls. */}
          {dataVisible && (
            <div role="tabpanel" id="ai-panel-data" aria-labelledby="ai-tab-data" hidden={tab !== 'data'}>
              <div id="ai-data">
                <DataPanel user={user} config={config} onDataset={setDataset} onReady={openTraining} />
              </div>
              <div id="ai-training" data-testid="training-workflow">
                <TrainingPanel user={user} dataset={dataset} />
              </div>
            </div>
          )}
        </>
      ) : (
        !error && <p role="status">{t.loadingAiCenter}</p>
      )}
    </div>
  );
}
export function AiCenterPage() {
  const { user } = useAuth();
  if (!user || !['ADMIN', 'STORE_MANAGER'].includes(user.role)) return null;
  return <Workspace key={`${user.id}-${user.role}-${user.locationId}`} user={user} />;
}

function usePageCopy() {
  const t = useScreen('ai_center_page');

  return { t };
}
