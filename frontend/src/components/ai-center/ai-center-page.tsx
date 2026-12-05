'use client';
import { useMessages, useScreen } from '@/i18n/provider';
import { useEffect, useState } from 'react';
import { BrainCircuit, Database, MessagesSquare } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import type { Config, Dataset } from './types';
import { aiGet, ErrorBox, messageOf } from './shared';
import { DataPanel } from './data-panel';
import { TrainingPanel } from './training-panel';
import { ChatPanel } from './chat-panel';
import './ai-center.css';

type AiTab = 'chat' | 'data';
/** #ai-chat (default) opens the assistant; #ai-data / #ai-training open the training tab. */
function tabFromHash(hash: string): AiTab {
  return hash === '#ai-data' || hash === '#ai-training' ? 'data' : 'chat';
}

function Workspace({ user }: { user: NonNullable<ReturnType<typeof useAuth>['user']> }) {
  const { t } = usePageCopy();
  const { vi } = useMessages();
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState('');
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [tab, setTab] = useState<AiTab>('chat');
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
    const sync = () => setTab(tabFromHash(window.location.hash));
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  function select(next: AiTab, anchor = next === 'chat' ? 'ai-chat' : 'ai-data') {
    setTab(next);
    // Same page, no navigation and no extra history entry; both panels stay mounted.
    window.history.replaceState(window.history.state, '', `#${anchor}`);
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
  ];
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
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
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
          <div role="tabpanel" id="ai-panel-data" aria-labelledby="ai-tab-data" hidden={tab !== 'data'}>
            <div id="ai-data">
              <DataPanel user={user} config={config} onDataset={setDataset} onReady={openTraining} />
            </div>
            <div id="ai-training" data-testid="training-workflow">
              <TrainingPanel user={user} dataset={dataset} />
            </div>
          </div>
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
