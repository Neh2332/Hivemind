import { Component, type ReactNode } from "react";
import { EmptyState } from "./EmptyState";

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  reset = () => this.setState({ failed: false });

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="view">
        <div className="view-body">
          <div role="alert">
            <EmptyState title="This page hit an error." body="The rest of Hivemind still works. Try again, or open another page." action={{ label: "Try again", onClick: this.reset }} />
          </div>
        </div>
      </div>
    );
  }
}
