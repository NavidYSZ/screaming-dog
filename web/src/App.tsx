import { useEffect } from 'react';
import { useStore, type AreaId } from './lib/store.ts';
import { initAgent } from './lib/agent.ts';
import { TopBar } from './components/TopBar.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { Hero } from './components/Hero.tsx';
import { DataView } from './components/DataView.tsx';
import { Dashboard } from './components/Dashboard.tsx';
import { IssuesView } from './components/IssuesView.tsx';
import { AgentView } from './components/AgentView.tsx';
import { CrawlsView } from './components/CrawlsView.tsx';
import { SettingsDrawer } from './components/SettingsDrawer.tsx';
import { ListDialog } from './components/ListDialog.tsx';
import { Toasts } from './components/ui.tsx';

export function App() {
  const ready = useStore((s) => s.ready);
  const hasCrawl = useStore((s) => s.crawlId !== null);
  const view = useStore((s) => s.view);
  useEffect(initAgent, []);

  let main = null;
  if (ready && view === 'crawls') main = <CrawlsView />;
  else if (ready && !hasCrawl) main = <Hero />;
  else if (ready && view === 'overview') main = <Dashboard />;
  else if (ready && view === 'agent') main = <AgentView />;
  else if (ready && view === 'issues') main = <IssuesView />;
  else if (ready) main = <DataView area={view as AreaId} />;

  return (
    <div className="flex h-full flex-col bg-bg text-fg">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        {hasCrawl && <Sidebar />}
        <main className="flex min-w-0 flex-1 flex-col">{main}</main>
      </div>
      <StatusBar />
      <SettingsDrawer />
      <ListDialog />
      <Toasts />
    </div>
  );
}
