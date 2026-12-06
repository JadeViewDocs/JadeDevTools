import { createContext, useContext, useState, type ReactNode } from "react";

interface ToolbarContextValue {
  content: ReactNode;
  setContent: (node: ReactNode) => void;
}

const ToolbarContext = createContext<ToolbarContextValue>({
  content: null,
  setContent: () => {},
});

export function TitlebarSlotProvider({ children }: { children: ReactNode }) {
  const [content, setContent] = useState<ReactNode>(null);
  return (
    <ToolbarContext.Provider value={{ content, setContent }}>
      {children}
    </ToolbarContext.Provider>
  );
}

export function useTitlebarContent(): ReactNode {
  return useContext(ToolbarContext).content;
}

export function useSetTitlebarContent() {
  return useContext(ToolbarContext).setContent;
}
