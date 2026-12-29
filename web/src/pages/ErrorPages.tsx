import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Primitives';

/** Exact Section 3.3 wording — never reveals whether a record exists */
export function NoAccessPage() {
  return (
    <div className="empty-state" style={{ maxWidth: 480, margin: '48px auto' }}>
      <h1 className="t-section">You don't have access to this page</h1>
      <p className="t-body t-muted">
        If you need access, ask the Administrator.
      </p>
      <Link to="/my-work" className="btn btn-primary">
        Go to My Work
      </Link>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="empty-state" style={{ maxWidth: 480, margin: '48px auto' }}>
      <h1 className="t-section">This page couldn't be found</h1>
      <p className="t-body t-muted">
        Check the link or return to your workspace.
      </p>
      <Link to="/my-work" className="btn btn-primary">
        Go to My Work
      </Link>
    </div>
  );
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Intentionally suppress stack traces from user UI (Section 15.3)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="empty-state" style={{ maxWidth: 480, margin: '48px auto' }}>
          <h1 className="t-section">Something went wrong</h1>
          <p className="t-body t-muted">Nothing was changed. Reload or return to My Work.</p>
          <Button variant="primary" onClick={() => window.location.assign('/my-work')}>
            Go to My Work
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}
