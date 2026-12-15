export {};

declare global {
  interface Window {
    electronStudio?: {
      isElectron: boolean;
      selectDirectory: () => Promise<string | null>;
      revealInFolder: (targetPath: string) => Promise<boolean>;
    };
  }
}
