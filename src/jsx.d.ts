import 'preact';

declare module 'preact' {
  namespace JSX {
    interface IntrinsicElements {
      /** chessground's custom element, reused for pockets and the promotion picker. */
      piece: HTMLAttributes<HTMLElement>;
    }
  }
}
