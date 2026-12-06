import "react";

declare module "react" {
  interface HTMLAttributes<T> {
    "jade-region-drag"?: string;
    "jade-region-no-drag"?: string;
    "jade-allow-contextmenu"?: string;
  }
}

export interface JadeBridge {
  invoke: (
    command: string,
    payload?: unknown,
    options?: { timeout?: number },
  ) => Promise<unknown>;
  on: (eventType: string, callback: (payload: unknown) => void) => () => void;
  /** 原生系统对话框（JadeView v3，方法均返回 Promise） */
  dialog?: JadeDialog;
}

export interface JadeDialogFilter {
  name: string;
  extensions: string[];
}

export interface JadeOpenDialogOptions {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
  filters?: JadeDialogFilter[];
  properties?: string[];
  blocking?: boolean;
}

export interface JadeSaveDialogOptions {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
  filters?: JadeDialogFilter[];
  blocking?: boolean;
}

export interface JadeDialog {
  showOpenDialog(options: JadeOpenDialogOptions): Promise<{ canceled: boolean; filePaths: string[] }>;
  showSaveDialog(options: JadeSaveDialogOptions): Promise<{ canceled: boolean; filePath: string }>;
  showMessageBox?(options: { title?: string; message?: string; buttons?: string[]; type?: string }): Promise<{ response: number }>;
  showErrorBox?(title: string, content: string): Promise<void>;
}

declare global {
  interface Window {
    jade?: JadeBridge;
  }
}
