import { Moon, Sun } from '@phosphor-icons/react';
import type { MouseEvent } from 'react';
import { useTheme } from '../lib/theme';
import type { Connection } from '../lib/useStatus';
import { Logo } from './Logo';

const LIVE_LABEL: Record<Connection, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
};

export function Header({ navigate, connection }: { navigate: (to: string) => void; connection?: Connection }) {
  const [theme, toggleTheme] = useTheme();
  const go = (to: string) => (event: MouseEvent) => {
    event.preventDefault();
    navigate(to);
  };

  return (
    <header className="site-header wrap">
      <a className="brand" href="/" onClick={go('/')} aria-label="Faro status, home">
        <Logo />
        <span>faro</span>
      </a>
      <nav className="nav" aria-label="Main">
        <a href="/docs">API docs</a>
        <a href="/admin" onClick={go('/admin')}>
          Admin
        </a>
      </nav>
      <span className="grow" />
      {connection && (
        <span className="live" data-state={connection} role="status">
          <i aria-hidden="true" />
          {LIVE_LABEL[connection]}
        </span>
      )}
      <button
        type="button"
        className="icon-btn"
        onClick={toggleTheme}
        aria-label={theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'}
      >
        {theme === 'dark' ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
      </button>
    </header>
  );
}
