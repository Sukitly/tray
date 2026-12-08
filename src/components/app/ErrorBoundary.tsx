import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface Props {
  children: ReactNode;
}
interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    console.error("Tray UI encountered an unexpected rendering error.");
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <main className="grid gap-3 p-4">
        <p role="alert" className="text-sm font-medium text-destructive">
          Tray encountered an unexpected rendering error.
        </p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => this.setState({ hasError: false })}
        >
          Reload view
        </Button>
      </main>
    );
  }
}
