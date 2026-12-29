'use client';

import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';

import { cn } from '@/lib/utils';

const Tabs = TabsPrimitive.Root;

interface TabIndicatorRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function assignRef<T>(ref: React.ForwardedRef<T>, value: T | null): void {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}

const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, children, ...props }, forwardedRef) => {
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const [indicator, setIndicator] = React.useState<TabIndicatorRect | null>(null);
  const [ready, setReady] = React.useState(false);

  const measureActiveTrigger = React.useCallback(() => {
    const listEl = listRef.current;
    if (!listEl) return;

    const activeTrigger = listEl.querySelector<HTMLElement>(
      '[data-slot="tabs-trigger"][data-state="active"], [role="tab"][data-state="active"]',
    );

    // JSDOM / 未布局态下 offsetWidth 为 0，优雅回退至 Trigger 自身 data-[state=active] 背景样式
    if (!activeTrigger || activeTrigger.offsetWidth === 0) {
      setIndicator((prev) => (prev === null ? prev : null));
      return;
    }

    const next: TabIndicatorRect = {
      left: activeTrigger.offsetLeft,
      top: activeTrigger.offsetTop,
      width: activeTrigger.offsetWidth,
      height: activeTrigger.offsetHeight,
    };

    setIndicator((prev) => {
      if (
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  React.useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl) return undefined;

    measureActiveTrigger();

    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(() => setReady(true))
        : null;

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => {
        measureActiveTrigger();
      });
      mutationObserver.observe(listEl, {
        attributes: true,
        attributeFilter: ['data-state', 'class'],
        childList: true,
        subtree: true,
      });
    }

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measureActiveTrigger();
      });
      resizeObserver.observe(listEl);
      for (const child of Array.from(listEl.children)) {
        resizeObserver.observe(child);
      }
    }

    return () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [measureActiveTrigger]);

  const setMergedRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      listRef.current = node;
      assignRef(forwardedRef, node);
    },
    [forwardedRef],
  );

  return (
    <TabsPrimitive.List
      ref={setMergedRef}
      data-slot="tabs-list"
      data-has-indicator={indicator ? 'true' : undefined}
      className={cn(
        'group/tabs-list bg-muted text-muted-foreground relative inline-flex h-9 w-fit items-center justify-center rounded-lg p-1',
        className,
      )}
      {...props}
    >
      {indicator && (
        <span
          aria-hidden="true"
          data-slot="tabs-indicator"
          style={{
            transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`,
            width: `${indicator.width}px`,
            height: `${indicator.height}px`,
          }}
          className={cn(
            'bg-background dark:border-input dark:bg-input/40 pointer-events-none absolute top-0 left-0 z-0 rounded-md border border-transparent shadow-sm',
            ready &&
              'transition-[transform,width,height] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
          )}
        />
      )}
      {children}
    </TabsPrimitive.List>
  );
});
TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    data-slot="tabs-trigger"
    className={cn(
      'data-[state=active]:bg-background dark:data-[state=active]:text-foreground focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:outline-ring dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 text-foreground dark:text-muted-foreground relative z-10 inline-flex h-[calc(100%-1px)] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-sm font-medium whitespace-nowrap transition-[color,box-shadow] duration-150 focus-visible:ring-[3px] focus-visible:outline-1 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:shadow-sm group-data-[has-indicator=true]/tabs-list:data-[state=active]:border-transparent group-data-[has-indicator=true]/tabs-list:data-[state=active]:bg-transparent group-data-[has-indicator=true]/tabs-list:data-[state=active]:shadow-none',
      className,
    )}
    {...props}
  />
));
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    data-slot="tabs-content"
    className={cn('claw-panel-enter flex-1 outline-none', className)}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
