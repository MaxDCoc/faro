import { useCallback, useEffect, useState } from 'react';
import { Admin } from './pages/Admin';
import { StatusPage } from './pages/StatusPage';

/** A tiny router: two pages do not need a library. */
function usePath(): [string, (to: string) => void] {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = useCallback((to: string) => {
    window.history.pushState({}, '', to);
    setPath(to);
    window.scrollTo(0, 0);
  }, []);
  return [path, navigate];
}

export function App() {
  const [path, navigate] = usePath();
  return path.startsWith('/admin') ? <Admin navigate={navigate} /> : <StatusPage navigate={navigate} />;
}
