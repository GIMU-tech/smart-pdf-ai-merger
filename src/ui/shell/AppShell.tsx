import type { ReactNode } from 'react';
import type { LayoutMode } from '../../app/layoutMode';
import type { AppTab } from '../../app/navigation';
import { ContentFrame } from './ContentFrame';
import { GlobalSidebar } from './GlobalSidebar';

type AppShellProps = {
  activeTab: AppTab;
  layoutMode: LayoutMode;
  onTabChange: (tab: AppTab) => void;
  onHomeRequest?: () => void;
  children: ReactNode;
};

export function AppShell({ activeTab, layoutMode, onTabChange, onHomeRequest, children }: AppShellProps) {
  return (
    <div className="flex h-dvh min-h-0 bg-app text-primary">
      <GlobalSidebar activeTab={activeTab} onTabChange={onTabChange} onHomeRequest={onHomeRequest} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ContentFrame
          mode={layoutMode}
          edgeToEdge={activeTab === 'illustrator' || activeTab === 'preflight'}
          aria-label={activeTab === 'home' ? '홈 작업 공간' : '기능 작업 공간'}
        >
          {children}
        </ContentFrame>
      </div>
    </div>
  );
}
