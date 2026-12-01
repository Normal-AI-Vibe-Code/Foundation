/**
 * The neuron view's mark: a body in the middle, two lanes coming in on the left and two leaving on the right.
 * One drawing for a section's header, menus and ⌘K, in the colour of whatever wears it.
 */
export function NeuronGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg className="neuron-mark" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden>
      <circle cx="8" cy="8" r="2.6" fill="currentColor" stroke="none" />
      <path d="M1 4.2h2.4l2.5 2.3M1 11.8h2.4l2.5-2.3" opacity="0.62" />
      <path d="M15 4.2h-2.4l-2.5 2.3M15 11.8h-2.4l-2.5-2.3" />
    </svg>
  );
}
