window.__ModuleLoader__.load({
  id: 'miishka-dsh-theme',
  factory(require) {
    const tokens = {
      '--dsw-alias-bg-base': { light: '#F8FAFC', dark: '#0B1220' },
      '--dsw-alias-bg-layer-1': { light: '#FFFFFF', dark: '#111C2E' },
      '--dsw-alias-bg-layer-2': { light: '#DCE5EF', dark: '#16233A' },
      '--dsw-alias-bg-overlay': { light: '#FFFFFF', dark: '#111C2E' },
      '--dsw-alias-border-l1': { light: '#E2E8F0', dark: '#26344A' },
      '--dsw-alias-border-l2': { light: '#CBD5E1', dark: '#34455F' },
      '--dsw-alias-brand-primary': { light: '#1C5171', dark: '#38DFD5' },
      '--dsw-alias-label-primary': { light: '#192649', dark: '#F5F7FB' },
      '--dsw-alias-label-secondary': { light: '#475569', dark: '#A8B8CC' },
      '--dsw-alias-state-error-primary': { light: '#B91C1C', dark: '#FF6B5E' },
      '--dsw-alias-state-idle-primary': { light: '#8FA3B8', dark: '#6F82A3' },
      '--dsw-alias-state-success-primary': { light: '#0F7B57', dark: '#38DFD5' },
      '--dsw-alias-state-warn-primary': { light: '#B45309', dark: '#F2B74A' },
      '--dsw-specific-sidebar-fill': { light: '#192649', dark: '#0E192B' },
    };
    return {
      inject: ['theme'],
      apply(ctx) {
        ctx.effect(() => ctx.theme.overrideTokens('miishka-dsh-theme', tokens));
      },
    };
  },
});
