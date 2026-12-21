export default function PlusIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg className={className} aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M7 0C7.55192 0 8 0.448085 8 1V6H13C13.5519 6 14 6.44808 14 7C14 7.55192 13.5519 8 13 8H8V13C8 13.5519 7.55192 14 7 14C6.44808 14 6 13.5519 6 13V8H1C0.448085 8 0 7.55192 0 7C0 6.44808 0.448085 6 1 6H6V1C6 0.448085 6.44808 0 7 0Z"
        fill="currentColor"
      />
    </svg>
  );
}
