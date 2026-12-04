export const KeyIcon = ({ className }: { className?: string }) => (
  <svg
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    stroke="currentColor"
    strokeWidth="1.5"
    className={className ?? ""}
  >
    <circle cx="8" cy="15" r="4" />
    <path d="M11,12 L20,3 M16,7 L19,10 M14,9 L17,12" />
  </svg>
);
