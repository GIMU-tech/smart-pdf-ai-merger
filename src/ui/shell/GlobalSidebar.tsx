import { useState } from 'react';
import { Home, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { AppTab } from '../../app/navigation';
import { TOOL_GROUPS, toolsForGroup } from '../../app/toolCatalog';
import { cn } from '../../lib/utils';
import { GaniFlowLogo } from '../brand/GaniFlowLogo';

type GlobalSidebarProps = {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  onHomeRequest?: () => void;
};

export function GlobalSidebar({ activeTab, onTabChange, onHomeRequest }: GlobalSidebarProps) {
  const [collapsed, setCollapsed] = useState(false);

  const goHome = () => {
    if (onHomeRequest) onHomeRequest();
    else onTabChange('home');
  };

  return (
    <aside
      className={cn(
        'relative z-30 flex h-dvh flex-none flex-col border-r border-border bg-panel px-3 py-4 transition-[width] duration-200',
        collapsed ? 'w-[72px]' : 'w-[224px]',
      )}
      aria-label="GANI FLOW 전역 메뉴"
    >
      <div className="mb-5 flex h-10 items-center gap-1">
        <button
          type="button"
          onClick={goHome}
          className={cn(
            'flex h-10 min-w-0 flex-1 items-center rounded-control px-2 text-left transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
            collapsed && 'justify-center px-0',
          )}
          aria-label="GANI FLOW 홈"
          title="GANI FLOW"
        >
          <GaniFlowLogo compact className={cn(collapsed && 'justify-center [&>span]:hidden')} />
        </button>
        <button
          type="button"
          onClick={() => setCollapsed(value => !value)}
          className="flex size-8 flex-none items-center justify-center rounded-control text-muted transition-colors hover:bg-subtle hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          aria-label={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
          title={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
        >
          {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
        </button>
      </div>

      <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto" aria-label="기능 메뉴">
        <button
          type="button"
          onClick={goHome}
          aria-current={activeTab === 'home' ? 'page' : undefined}
          className={cn(
            'flex h-9 w-full items-center rounded-control text-xs font-semibold transition-colors',
            collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5',
            activeTab === 'home' ? 'bg-selected text-primary' : 'text-muted hover:bg-subtle hover:text-primary',
          )}
          title="AI 작업"
        >
          <Home className="size-4 flex-none" />
          {!collapsed && <span>AI 작업</span>}
        </button>

        <div className="my-3 border-t border-border" />

        {TOOL_GROUPS.map(group => (
          <div key={group.id} className="mb-3 last:mb-0">
            {!collapsed && <p className="px-2 pb-1 text-[10px] font-semibold text-muted">{group.label}</p>}
            <div className="space-y-1">
              {toolsForGroup(group.id).map(({ tab, label, icon: Icon, beta }) => {
                const active = activeTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => onTabChange(tab)}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex h-9 w-full items-center rounded-control text-xs font-semibold transition-colors',
                      collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5',
                      active ? 'bg-selected text-primary' : 'text-muted hover:bg-subtle hover:text-primary',
                    )}
                    aria-label={`${label}${beta ? ' 베타' : ''}`}
                    title={label}
                  >
                    <Icon className="size-4 flex-none" />
                    {!collapsed && (
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate">{label}</span>
                        {beta && <span className="text-[9px] font-semibold text-muted">BETA</span>}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
    </aside>
  );
}
