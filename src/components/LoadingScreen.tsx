export const LoadingScreen = () => (
  <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-background text-foreground">
    <div className="animate-spin rounded-full h-8 w-8 border-2 border-muted border-t-foreground" />
    <p className="text-sm text-muted-foreground">Conectando...</p>
  </div>
);
