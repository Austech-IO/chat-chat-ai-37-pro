import React, { Component, ErrorInfo, ReactNode } from "react";
import { AlertTriangle, RefreshCw, Home } from "lucide-react";
import { Button } from "@/components/ui/button";

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Uncaught error captured by ErrorBoundary:", error, errorInfo);
  }

  public handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[360px] w-full flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center space-y-4 shadow-[var(--shadow)]">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-500">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="font-heading text-lg font-semibold text-[var(--text)]">
                {this.props.fallbackTitle || "Something went wrong"}
              </h2>
              <p className="text-xs text-[var(--muted)] leading-relaxed">
                An unexpected interface error occurred. You can reload this view or navigate back to safety.
              </p>
              {this.state.error?.message && (
                <div className="mt-2 p-2 rounded-lg bg-[var(--surface2)] text-[11px] font-mono text-[var(--muted)] break-words text-left max-h-24 overflow-y-auto">
                  {this.state.error.message}
                </div>
              )}
            </div>
            <div className="flex items-center justify-center gap-2 pt-2">
              <Button
                variant="outline"
                size="sm"
                onClick={this.handleReset}
                className="text-xs gap-1.5 border-[var(--border)]"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Try again
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  window.location.href = "/dashboard/chat";
                }}
                className="text-xs gap-1.5 bg-[var(--accent)] text-white hover:opacity-90"
              >
                <Home className="h-3.5 w-3.5" /> Back to Chat
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
