import type { PluginSdkGuideSource } from './plugin-manager-view.ts';

const sdkGuideFiles = import.meta.glob<string>('./docs/PLUGIN-SDK-GUIDE.md', {
  query: '?raw',
  import: 'default',
});

/** Lazy Vite raw loader for UNK AI's self-contained Plugin SDK technical guide. */
export const PLUGIN_SDK_GUIDE: PluginSdkGuideSource = {
  title: '插件开发技术文档',
  version: '1.3.0',
  sdkApiVersion: 1,
  fileName: 'UNK-AI-Plugin-SDK-Guide.md',
  localPath: 'src/sidepanel/features/plugins/docs/PLUGIN-SDK-GUIDE.md',
  async load() {
    const loader = sdkGuideFiles['./docs/PLUGIN-SDK-GUIDE.md'];
    if (!loader) throw new Error('未能读取插件开发技术文档。');
    return loader();
  },
};
