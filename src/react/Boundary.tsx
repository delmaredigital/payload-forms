import { Component, Suspense, type ReactNode } from 'react'

/** Keeps a mistake in someone else's component from taking everything around it down. */
export class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { broken: boolean }> {
  override state = { broken: false }
  static getDerivedStateFromError() { return { broken: true } }
  override render() {
    // On the server, only Suspense can catch an error. The browser then tries again.
    return this.state.broken ? this.props.fallback : <Suspense fallback={this.props.fallback}>{this.props.children}</Suspense>
  }
}
