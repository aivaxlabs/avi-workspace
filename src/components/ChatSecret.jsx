import { createContext } from 'preact';
import { useContext, useEffect, useId, useRef, useState } from 'preact/hooks';

const SecretScope = createContext(null);

export function SecretMessageScope({ children }) {
  const [revealCount, setRevealCount] = useState(0);
  return <SecretScope.Provider value={{ revealCount, setRevealCount }}>{children}</SecretScope.Provider>;
}

export function ChatSecret({ value, inline }) {
  const scope = useContext(SecretScope);
  const revealCount = scope?.revealCount ?? 0;
  const [override, setOverride] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef(null);
  const menuItem = useRef(null);
  const valueId = useId();
  const visible = override?.revealCount === revealCount ? override.visible : revealCount > 0;
  const Element = inline ? 'span' : 'div';

  useEffect(() => {
    if (menuOpen) menuItem.current?.focus();
  }, [menuOpen]);

  function closeMenu() {
    setMenuOpen(false);
    trigger.current?.focus();
  }

  async function copyValue() {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus('Copied');
    } catch {
      setCopyStatus('Could not copy secret');
    }
  }

  return <Element class={`chat-secret${inline ? ' is-inline' : ''}`}>
    <span class="chat-secret-label"><i class="ri-lock-line" aria-hidden="true" />Secret</span>
    <span class="chat-secret-actions">
      <button type="button" disabled={!value} onClick={copyValue}>{copyStatus === 'Copied' ? 'Copied' : 'Copy'}</button>
      <span class="chat-secret-view" onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
      }} onKeyDown={(event) => {
        if (event.key === 'Escape' && menuOpen) {
          event.stopPropagation();
          closeMenu();
        } else if (scope && value && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault();
          setMenuOpen(true);
        }
      }}>
        <button type="button" disabled={!value} aria-expanded={visible} aria-controls={valueId}
          onClick={() => setOverride({ revealCount, visible: !visible })}>{visible ? 'Hide' : 'View'}</button>
        {scope && <button ref={trigger} type="button" disabled={!value} aria-label="Secret visibility options"
          aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
          <i class="ri-arrow-down-s-line" aria-hidden="true" />
        </button>}
        {menuOpen && <span class="chat-secret-menu" role="menu" aria-label="Secret visibility options">
          <button ref={menuItem} type="button" role="menuitem" onClick={() => {
            scope.setRevealCount((count) => count + 1);
            closeMenu();
          }}>View all</button>
        </span>}
      </span>
    </span>
    <code id={valueId} hidden={!visible}>{visible ? value : null}</code>
    {copyStatus && copyStatus !== 'Copied' && <span role="status">{copyStatus}</span>}
  </Element>;
}
