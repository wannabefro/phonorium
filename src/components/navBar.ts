import { getInitialTheme, toggleTheme, type ThemeMode } from '../utils/theme';

export type NavRoute = 'home' | 'bench' | 'archive' | 'xray';

export interface NavBarOptions {
  overlay?: boolean;
  onToggleXray?: () => void;
  mountTarget?: HTMLElement;
}

export interface NavBarHandle {
  element: HTMLElement;
  setXrayOpen: (open: boolean) => void;
  destroy: () => void;
}

const NAV_ITEMS: Array<{ route: NavRoute; label: string; href: string }> = [
  { route: 'home', label: 'Studio', href: '/' },
  { route: 'bench', label: 'Bench', href: '/bench/' },
  { route: 'archive', label: 'Archive', href: '/archive/' },
  { route: 'xray', label: 'X-Ray', href: '/xray/' },
];

function createThemeIcon(theme: ThemeMode): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  if (theme === 'dark') {
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '3.2');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '1.4');
    svg.appendChild(circle);

    const rays = [
      '8 1.5 8 3',
      '8 13 8 14.5',
      '1.5 8 3 8',
      '13 8 14.5 8',
      '3.4 3.4 4.5 4.5',
      '11.5 11.5 12.6 12.6',
      '12.6 3.4 11.5 4.5',
      '4.5 11.5 3.4 12.6',
    ];
    for (const d of rays) {
      const [x1, y1, x2, y2] = d.split(' ');
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', x1);
      line.setAttribute('y1', y1);
      line.setAttribute('x2', x2);
      line.setAttribute('y2', y2);
      line.setAttribute('stroke', 'currentColor');
      line.setAttribute('stroke-width', '1.3');
      line.setAttribute('stroke-linecap', 'round');
      svg.appendChild(line);
    }
  } else {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute(
      'd',
      'M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.8 5.8 0 1 0 6.8 6.8Z',
    );
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.4');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
  }
  return svg;
}

export function mountNavBar(
  activeRoute: NavRoute,
  options: NavBarOptions = {},
): NavBarHandle {
  const header = document.createElement('header');
  header.className = options.overlay ? 'ph-nav ph-nav-overlay' : 'ph-nav';
  header.setAttribute('role', 'banner');

  const brand = document.createElement('a');
  brand.className = 'ph-brand';
  brand.href = '/';
  brand.setAttribute('aria-label', 'Phonorium Home');

  const brandMark = document.createElement('span');
  brandMark.className = 'ph-brand-mark';
  brandMark.setAttribute('aria-hidden', 'true');

  const brandText = document.createElement('span');
  brandText.textContent = 'PHONORIUM';
  brand.append(brandMark, brandText);

  const nav = document.createElement('nav');
  nav.className = 'ph-nav-links';
  nav.setAttribute('aria-label', 'Primary navigation');

  for (const item of NAV_ITEMS) {
    const link = document.createElement('a');
    link.className = 'ph-nav-link';
    link.href = item.href;
    link.textContent = item.label;
    if (item.route === activeRoute) {
      link.setAttribute('aria-current', 'page');
    }
    nav.appendChild(link);
  }

  const actions = document.createElement('div');
  actions.className = 'ph-nav-actions';

  const currentTheme = (): ThemeMode => {
    const t = document.documentElement.dataset.theme;
    return t === 'dark' || t === 'light' ? t : getInitialTheme();
  };

  const themeBtn = document.createElement('button');
  themeBtn.type = 'button';
  themeBtn.className = 'ph-btn ph-btn-sm ph-btn-ghost';
  themeBtn.id = 'ph-theme-toggle';

  const renderThemeBtn = (theme: ThemeMode) => {
    themeBtn.replaceChildren(createThemeIcon(theme));
    const label = document.createElement('span');
    label.className = 'ph-sr-only';
    label.textContent = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    themeBtn.appendChild(label);
    themeBtn.title = theme === 'dark' ? 'Switch to warm paper light mode' : 'Switch to walnut darkroom mode';
    themeBtn.setAttribute('aria-label', themeBtn.title);
    themeBtn.setAttribute('aria-pressed', String(theme === 'dark'));
  };
  renderThemeBtn(currentTheme());

  themeBtn.addEventListener('click', () => {
    const next = toggleTheme();
    renderThemeBtn(next);
  });

  const onThemeEvent = (event: Event) => {
    const custom = event as CustomEvent<ThemeMode>;
    renderThemeBtn(custom.detail ?? currentTheme());
  };
  window.addEventListener('phonorium:theme', onThemeEvent);

  const xrayBtn = document.createElement('button');
  xrayBtn.type = 'button';
  xrayBtn.className = 'ph-btn ph-btn-sm';
  xrayBtn.id = 'ph-xray-toggle';
  xrayBtn.setAttribute('aria-expanded', 'false');
  xrayBtn.setAttribute('aria-controls', 'xray-drawer');
  xrayBtn.title = 'Toggle Platform X-Ray telemetry HUD (X)';

  const xrayDot = document.createElement('span');
  xrayDot.className = 'ph-xray-dot';
  xrayDot.dataset.state = 'ok';
  xrayDot.setAttribute('aria-hidden', 'true');

  const xrayLabel = document.createElement('span');
  xrayLabel.textContent = 'HUD';
  xrayBtn.append(xrayDot, xrayLabel);

  if (options.onToggleXray) {
    xrayBtn.addEventListener('click', () => options.onToggleXray?.());
  } else {
    xrayBtn.addEventListener('click', () => {
      const drawer = document.getElementById('xray-drawer');
      if (!drawer) {
        window.location.href = '/xray/';
        return;
      }
      if ('showPopover' in HTMLElement.prototype && drawer.hasAttribute('popover')) {
        try {
          if (drawer.matches(':popover-open')) {
            drawer.hidePopover();
          } else {
            drawer.showPopover();
          }
          return;
        } catch {
          // fall through to attribute toggle
        }
      }
      const next = drawer.getAttribute('data-open') !== 'true';
      drawer.setAttribute('data-open', String(next));
      xrayBtn.setAttribute('aria-expanded', String(next));
    });
  }

  actions.append(themeBtn, xrayBtn);
  header.append(brand, nav, actions);

  const target = options.mountTarget ?? document.body;
  const existing = target.querySelector('header.ph-nav');
  if (existing) {
    existing.replaceWith(header);
  } else if (target === document.body) {
    target.prepend(header);
  } else {
    target.appendChild(header);
  }

  return {
    element: header,
    setXrayOpen(open: boolean) {
      xrayBtn.setAttribute('aria-expanded', String(open));
      if (open) {
        xrayBtn.style.borderColor = 'var(--accent)';
        xrayBtn.style.color = 'var(--accent)';
      } else {
        xrayBtn.style.borderColor = '';
        xrayBtn.style.color = '';
      }
    },
    destroy() {
      window.removeEventListener('phonorium:theme', onThemeEvent);
    },
  };
}
