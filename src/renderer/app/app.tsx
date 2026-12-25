import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Mode, SessionRow, Settings } from '@shared/bridge-contract/bridge-contract';
import type { ProgressSummary } from '@core/progress/progress';
import { topicById, type Topic } from '@core/topics/topics';
import { bridge } from '../bridge/bridge';
import { AppHeader, type Tab } from '../components/app-header/app-header';
import { History } from '../screens/history/history';
import { Home } from '../screens/home/home';
import { Processing } from '../screens/processing/processing';
import { Report } from '../screens/report/report';
import { Research } from '../screens/research/research';
import { SetupCheck } from '../screens/setup-check/setup-check';
import { Speaking } from '../screens/speaking/speaking';
import { TopicSpin } from '../screens/topic-spin/topic-spin';

type Screen =
  | { name: Tab }
  | { name: 'spin'; mode: Mode }
  | { name: 'research'; topic: Topic; sessionId: string }
  | { name: 'speaking'; mode: Mode; topic: Topic; sessionId?: string; retryOf?: string }
  | { name: 'processing' | 'report'; sessionId: string };

export function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const [settings, setSettings] = useState<Settings | null>(null);
  const [progress, setProgress] = useState<ProgressSummary>();
  const [error, setError] = useState<string | null>(null);
  const starting = useRef(false); // a double click must not make two sessions
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));
  useEffect(() => void bridge().invoke('settings.get').then(setSettings, fail), []);
  const loadProgress = useCallback(() => void bridge().invoke('progress.summary').then(setProgress, fail), []);
  // Fresh whenever Home or History opens: a speech or a delete since may have changed it.
  useEffect(() => {
    if (screen.name === 'home' || screen.name === 'history') loadProgress();
  }, [screen.name, loadProgress]);
  /** The category and the last lengths are remembered in main's settings file. */
  const save = (next: Settings) => {
    setSettings(next);
    bridge().invoke('settings.set', next).catch(fail);
  };

  const home = useCallback(() => setScreen({ name: 'home' }), []);
  const history = useCallback(() => setScreen({ name: 'history' }), []);
  const processing = useCallback((sessionId: string) => setScreen({ name: 'processing', sessionId }), []);
  const report = useCallback(() => setScreen((s) => (s.name === 'processing' ? { name: 'report', sessionId: s.sessionId } : s)), []);
  const page = (body: ReactNode, current?: Tab) => (
    <>
      <AppHeader current={current} onNavigate={(name) => setScreen({ name })} streak={current && progress?.streak} />
      {error && <p role="alert">Settings: {error}</p>}
      {body}
    </>
  );
  /** Deep research makes its session now, so the notes have somewhere to save. `retryOf`: Retry this topic from a report. */
  const start = async (mode: Mode, topic: Topic, retryOf?: string) => {
    if (mode === 'off-the-cuff') return setScreen({ name: 'speaking', mode, topic, retryOf });
    if (!settings || starting.current) return;
    starting.current = true;
    try {
      const request = { mode, topicId: topic.id, researchSecs: settings.researchSecs, speechSecs: settings.speechSecs[mode], ...(retryOf && { retryOf }) };
      const { sessionId } = await bridge().invoke('session.create', request);
      setScreen({ name: 'research', topic, sessionId });
    } catch (err) {
      fail(err);
    } finally {
      starting.current = false;
    }
  };

  if (screen.name === 'speaking' && settings)
    return (
      <Speaking
        topic={screen.topic}
        speechSecs={settings.speechSecs[screen.mode]}
        cameraOn={settings.cameraOn}
        onCamera={(cameraOn) => save({ ...settings, cameraOn })}
        sessionId={screen.sessionId}
        retryOf={screen.retryOf}
        onDone={processing}
        onBack={home}
      />
    );
  if (screen.name === 'research' && settings)
    return (
      <Research
        topic={screen.topic}
        sessionId={screen.sessionId}
        researchSecs={settings.researchSecs}
        speechSecs={settings.speechSecs['deep-research']}
        onReady={() => setScreen({ name: 'speaking', mode: 'deep-research', topic: screen.topic, sessionId: screen.sessionId })}
        onLeave={home}
      />
    );
  if (screen.name === 'spin' && settings)
    return (
      <>
        {error && <p role="alert">{error}</p>}
        <TopicSpin
          key={screen.mode}
          mode={screen.mode}
          settings={settings}
          onCategory={(category) => save({ ...settings, category })}
          onStart={(topic) => void start(screen.mode, topic)}
          onBack={home}
        />
      </>
    );
  if (screen.name === 'processing')
    return (
      // Processing shares the Speaking stage, dark in either appearance, so recording and analysis read as one moment.
      <div className="stage">
        <Processing sessionId={screen.sessionId} onReady={report} onLeave={history} />
      </div>
    );
  const retry = (s: SessionRow) => {
    const topic = topicById(s.topicId);
    if (topic) void start(s.mode, topic, s.id);
  };
  const spin = (mode: Mode) => setScreen({ name: 'spin', mode });
  if (screen.name === 'report') return page(<Report sessionId={screen.sessionId} onReanalyse={() => processing(screen.sessionId)} onRetry={retry} />);
  if (screen.name === 'history')
    return page(
      <History progress={progress} onChange={loadProgress} onPractise={() => spin('off-the-cuff')} onOpen={(sessionId, name) => setScreen({ name, sessionId })} />,
      'history',
    );
  if (screen.name === 'setup') return page(<SetupCheck />, 'setup');
  return page(settings && <Home settings={settings} progress={progress} onChange={save} onSpin={spin} />, 'home');
}
