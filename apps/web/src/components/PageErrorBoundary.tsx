import { Component, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';

export default class PageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <div className="loading-screen error" role="alert">
      <p>页面资源加载失败，可能已有新版本。</p>
      <button className="button secondary" onClick={() => window.location.reload()}><RefreshCw size={14} />重新加载页面</button>
    </div>;
    return this.props.children;
  }
}
