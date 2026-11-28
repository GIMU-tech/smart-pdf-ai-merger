import { TOOL_CATALOG, type AppTab, type ToolCatalogItem } from './toolCatalog';

export type { AppTab } from './toolCatalog';

export type AppNavigationItem = Pick<ToolCatalogItem, 'tab' | 'label' | 'icon' | 'beta'>;

export const APP_NAVIGATION_ITEMS: readonly AppNavigationItem[] = TOOL_CATALOG.map(({ tab, label, icon, beta }) => ({
  tab,
  label,
  icon,
  beta,
}));
