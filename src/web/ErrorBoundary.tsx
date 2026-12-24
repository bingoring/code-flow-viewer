import { Component, type ReactNode } from "react";
import { focusOnArrival } from "./focusLoss";

interface Props {
  /** The session list, the first page itself: a link to it would lead nowhere. */
  home: boolean;
  children: ReactNode;
}

/** R129: a screen that cannot be drawn says so instead of leaving the page blank. React itself reports the error to the console. */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  retry = () => this.setState({ failed: false });

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="page">
        <h1 tabIndex={-1} ref={focusOnArrival}>화면을 그리지 못했습니다.</h1>
        <button type="button" onClick={this.retry}>다시 시도</button>
        {!this.props.home && <p><a href="#/">세션 목록</a></p>}
      </main>
    );
  }
}
