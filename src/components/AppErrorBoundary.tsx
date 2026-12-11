import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Bắt lỗi render để tránh trắng trang, hiển thị nguyên nhân và cho phép quay về Tổng quan.
 */
export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[AppErrorBoundary]', error, info.componentStack);
  }

  private handleReset = () => {
    sessionStorage.removeItem('smartfarm_active_page');
    window.location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div style={{ padding: 32, fontFamily: 'sans-serif', maxWidth: 900, margin: '0 auto' }}>
        <h2 style={{ color: '#b91c1c' }}>Giao diện gặp lỗi khi hiển thị</h2>
        <pre style={{ whiteSpace: 'pre-wrap', background: '#fef2f2', padding: 12, borderRadius: 8 }}>
          {error.message}
          {'\n\n'}
          {error.stack}
        </pre>
        <button type="button" onClick={this.handleReset} style={{ padding: '8px 16px' }}>
          Quay về Tổng quan
        </button>
      </div>
    );
  }
}
