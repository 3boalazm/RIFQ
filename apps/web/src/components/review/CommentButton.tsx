"use client";

/** Small bubble affordance shown next to every commentable item for a reviewer. */
export function CommentButton({
  label,
  caption,
  onClick,
}: {
  label: string;
  caption?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(event) => {
        // Some browsers do not focus buttons on pointer activation. Make this
        // button the dialog's restoration target for pointer and keyboard alike.
        event.currentTarget.focus();
        onClick();
      }}
      aria-label={label}
      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-pill border border-line bg-surface2 px-3 text-small font-medium text-primary hover:bg-primarySoft"
    >
      <svg aria-hidden="true" viewBox="0 0 20 20" className="me-1 h-4 w-4 fill-none stroke-current">
        <path
          d="M3 5.5A2.5 2.5 0 0 1 5.5 3h9A2.5 2.5 0 0 1 17 5.5v6A2.5 2.5 0 0 1 14.5 14H9l-4 3v-3H5.5A2.5 2.5 0 0 1 3 11.5z"
          strokeWidth="1.6"
        />
      </svg>
      {caption ?? label.split(" · ")[1] ?? ""}
    </button>
  );
}
