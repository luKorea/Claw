import { type ReactNode, useEffect, useRef, useState } from 'react';

export interface AnimatedInlineTrayProps {
  open: boolean;
  children: ReactNode;
}

/**
 * 基于 CSS Grid `.claw-accordion` + 180ms 延迟卸载的内联高度折叠容器：
 * 展开时同步挂载节点并在下一帧平滑展开，收起时平滑收缩淡出后卸载。
 */
export function AnimatedInlineTray({ open, children }: AnimatedInlineTrayProps) {
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(open);
  const lastContentRef = useRef<ReactNode>(children);

  if (open) {
    lastContentRef.current = children;
  }

  useEffect(() => {
    if (open) {
      setMounted(true);
      const frameId = window.requestAnimationFrame(() => {
        setEntered(true);
      });
      return () => window.cancelAnimationFrame(frameId);
    }

    setEntered(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open && !mounted) {
    return null;
  }

  const visuallyOpen = open && entered;

  return (
    <div
      className="claw-accordion"
      data-open={visuallyOpen ? 'true' : 'false'}
      aria-hidden={!open || undefined}
    >
      <div className="claw-accordion-inner">{open ? children : lastContentRef.current}</div>
    </div>
  );
}
