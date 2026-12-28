import type { ModelProfile, ProviderConfig } from '../types/domain.ts';
import type { AccountSession } from '../utils/account-auth.ts';
import type { Appearance } from '../ui/appearance-control.ts';
import type { ModelGenerationSettings } from './model-selection.ts';

type DiscoveredModel = Awaited<ReturnType<typeof fetchModels>>[number] & { maxTokens?: number | null };
type NumericField = 'temperature' | 'contextLength' | 'maxTokens';
type ResearchField = 'webSearchEndpoint' | 'webFetchEndpoint';
type FormControls = HTMLFormControlsCollection & Record<NumericField | ResearchField | 'endpointUrl' | 'apiKey', HTMLInputElement>;
type SettingsForm = HTMLFormElement & { elements: FormControls };
type CompanionToggle = 'companionDoze' | 'companionScroll' | 'companionAccents';
type AppearanceDraft = Partial<Record<keyof Appearance, unknown>>;
type TestConfig = ProviderConfig | ReturnType<typeof readForm>;
type ExportDownloadOptions = chrome.downloads.DownloadOptions;


let appearanceSaving = false;

async function initTheme() {
  try {
    const { theme = 'light', interfacePreferences } = await chrome.storage.local.get(['theme', 'interfacePreferences']);
    applySettingsTheme(theme);
    if (appearanceRevision === 0) applySettingsAppearance(interfacePreferences || DEFAULT_APPEARANCE);
  } catch {
    applySettingsTheme('light');
    if (appearanceRevision === 0) applySettingsAppearance(DEFAULT_APPEARANCE);
  }
}

function applySettingsTheme(theme: unknown): void {
  paintTheme(document, document.querySelector<HTMLButtonElement>('#settings-theme'), theme);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.theme && document.documentElement.dataset.seasonal !== 'pixel-day') {
    applySettingsTheme(changes.theme.newValue || 'light');
  }
  if (area === 'local' && (changes.providerConfig || changes.accountSession)) {
    void syncAccountOptionsState?.();
  }
  if (area === 'local' && changes.interfacePreferences && !appearanceSaving) {
    applySettingsAppearance(changes.interfacePreferences.newValue || DEFAULT_APPEARANCE);
  }
});

import { getProviderConfig, saveProviderConfig } from '../utils/storage.ts';
import { bindProviderRoutes } from './provider-routes.ts';
import { bindMemories } from './memory-controls.ts';
import { bindArchive } from './conversation-archive.ts';
import { bindUsage } from './usage-controls.ts';
import { bindBackupControls } from './backup-controls.ts';
import { withPreferenceLock } from '../utils/preference-lock.ts';
import { fetchModels, probeResearchCapabilities, resolveApiUrl } from '../utils/llm-client.ts';
import { credentialForModel, normalizeProfile, providerConfigUsable } from '../utils/profiles.ts';
import {
  chooseConversationDirectory,
  getDirectoryInfo,
  withUserDataDirectory,
  refreshDirectoryMeta,
  syncConversationOrganizationWithDirectory,
  syncLocalUserDataWithDirectory,
} from '../utils/local-directory.ts';
import { installLocalUserDataWatcher } from '../utils/local-user-data-sync.ts';
import { openNativeHelperFolder } from '../utils/native-helper-client.ts';
import {
  getAgentSettings,
  listOriginGrants,
  revokeOrigin,
  saveAgentSettings,
} from '../utils/agent-permissions.ts';
import { icon, hydrateIcons } from '../sidepanel/icons.ts';
import { attachControlFeedback } from '../ui/control-feedback.ts';
import { createPixelClock } from '../sidepanel/features/welcome/pixel-clock.ts';
import { paintTheme, transitionTheme } from '../ui/theme-control.ts';
import { applyAppearance, DEFAULT_APPEARANCE, normalizeAppearance } from '../ui/appearance-control.ts';
import { emptyState } from '../ui/empty-state.ts';
import { createModelSelection, updateModelDraft } from './model-selection.ts';
import { createModelCatalog } from './model-catalog.ts';
import { installSettingsNavigation, shouldShowSetupBanner } from './settings-navigation.ts';
import { capabilityLabels, paintSettingsChanges, settingsChanges } from './settings-changes.ts';
import { installSettingsSearch, revealSetting } from './settings-search.ts';
import { installSettingDefaults, previewAppearance } from './settings-defaults.ts';
import { validateModelGeneration } from './model-validation.ts';
import { installAgentSettings } from './agent-settings.ts';
import { createTemplateLibrary } from '../sidepanel/features/composer/template-library.ts';
import { createSkillLibrary } from '../sidepanel/features/skills/skill-library.ts';
import { BUILTIN_SKILLS } from '../sidepanel/features/skills/builtin-skills.ts';
import { createSkillLibraryView } from '../sidepanel/features/skills/skill-library-view.ts';
import { resolveBundledSkillManual } from '../sidepanel/features/skills/skill-vite-manuals.ts';
import { createLocalManualStore } from '../sidepanel/core/local-manual-store.ts';
import '../sidepanel/features/skills/skills.css';
import { createModelGateway } from '../app/model-gateway.ts';
import { recordUsage } from '../utils/usage-ledger.ts';
import { requestProfile } from '../utils/profiles.ts';
import { installSuggestionSettings } from './suggestion-settings.ts';
import { installUpdateSettings } from './update-settings.ts';
import { installFundSettings } from './fund-settings.ts';
import { installPluginSettings } from './plugin-settings.ts';
import { installAccountSettings } from './account-settings.ts';
import { getAccountSession } from '../utils/account-auth.ts';
import { awaitWithTimeout } from '../utils/abortable.ts';
import { recordDiagnostic, getDiagnosticStatus, collectDiagnosticLogs, flushDiagnostics } from '../utils/diagnostic-log.ts';
import { installRuntimeDiagnostics } from '../utils/diagnostic-observer.ts';
import { createDiagnosticExporter, diagnosticStatusText } from '../sidepanel/features/diagnostics/diagnostic-export.ts';
import { createExportDownloader } from '../sidepanel/features/export/download-export.ts';

const form = document.querySelector<SettingsForm>('#settings-form')!;
const statusElement = document.querySelector<HTMLElement>('#settings-status')!;
const saveButton = document.querySelector<HTMLButtonElement>('#save-settings')!;
const testButton = document.querySelector<HTMLButtonElement>('#test-connection')!;
const loadModelsButton = document.querySelector<HTMLButtonElement>('#load-models')!;
const loadModelsLabel = loadModelsButton.querySelector('.button-label')!;
const loadModelsFeedback = document.querySelector<HTMLElement>('#load-models-feedback')!;
const addModelButton = document.querySelector<HTMLButtonElement>('#add-model')!;
const modelSelect = document.querySelector<HTMLSelectElement>('#model-select')!;
const modelMeta = document.querySelector<HTMLElement>('#model-meta')!;
const modelLibrary = document.querySelector<HTMLElement>('#model-library')!;
const reasoningEnabled = document.querySelector<HTMLInputElement>('#reasoning-enabled')!;
const visionEnabled = document.querySelector<HTMLInputElement>('#vision-enabled')!;
const modelKind = document.querySelector<HTMLSelectElement>('#model-kind')!;
const imageModelSelect = document.querySelector<HTMLSelectElement>('#image-model-select')!;
const imageModelHint = document.querySelector<HTMLElement>('#image-model-hint')!;
const reasoningEffort = document.querySelector<HTMLSelectElement>('#reasoning-effort')!;
const reasoningEffortField = document.querySelector<HTMLElement>('#reasoning-effort-field')!;
const storageLocation = document.querySelector<HTMLElement>('#storage-location')!;
const storageStatus = document.querySelector<HTMLElement>('#storage-status')!;
const storageFeedback = document.querySelector<HTMLElement>('#storage-feedback')!;
bindBackupControls();
bindMemories();
bindArchive();
bindUsage();
const setupBanner = document.querySelector<HTMLElement>('#setup-banner')!;
const chooseDirectoryButton = document.querySelector<HTMLButtonElement>('#choose-directory')!;
const parametersModelName = document.querySelector<HTMLElement>('#parameters-model-name')!;
const webSearchEndpoint = document.querySelector<HTMLInputElement>('#web-search-endpoint')!;
const webFetchEndpoint = document.querySelector<HTMLInputElement>('#web-fetch-endpoint')!;
const webResearchEnabled = document.querySelector<HTMLInputElement>('#web-research-enabled')!;
const detectResearchButton = document.querySelector<HTMLButtonElement>('#detect-research')!;
const detectResearchLabel = detectResearchButton.querySelector('.button-label')!;
const researchFeedback = document.querySelector<HTMLElement>('#research-feedback')!;
let testController: AbortController | null = null;
let modelsController: AbortController | null = null;
let researchController: AbortController | null = null;
let discoveredModels: DiscoveredModel[] = [];
let hasDiscoveredModels = false;
let discoveredCredentials = '';
let profileLibrary: ModelProfile[] = [];
const modelCatalog = createModelCatalog<DiscoveredModel>({ getLibrary: () => profileLibrary });
const modelSelection = createModelSelection({
  getProfiles: () => profileLibrary,
  setProfiles: profiles => { profileLibrary = profiles; },
  readGeneration: currentGenerationSettings,
});
const autofilledFields = new Set<Element>();
let settingsReady = false;
let settingsRevision = 0;
let savedSettings: ReturnType<typeof readForm> | undefined;
let settingsDirty = false;
let hasSavedConfig = false;
let disposed = false;
let configBusy = false;
let accountManaged = false;
let syncAccountOptionsState: (() => Promise<void>) | null = null;
let diagnosticStatusVersion = 0;
const diagnosticStatus = document.querySelector<HTMLElement>('#diagnostic-status')!;
const diagnosticFeedback = document.querySelector<HTMLElement>('#diagnostic-feedback')!;
const diagnosticExporter = createDiagnosticExporter({ collect: collectDiagnosticLogs,
  download: createExportDownloader({ download: (options: ExportDownloadOptions) => chrome.downloads.download(options) }),
  notify: (message, kind: 'error' | 'success' | '' = '') => {
    if (disposed) return;
    diagnosticFeedback.hidden = !message;
    diagnosticFeedback.textContent = message;
    diagnosticFeedback.className = `inline-feedback ${kind}`;
  },
});
const removeRuntimeDiagnostics = installRuntimeDiagnostics(window, recordDiagnostic, 'options');
async function renderDiagnostics(flush = false) {
  const version = ++diagnosticStatusVersion;
  try {
    const status = await awaitWithTimeout(flush ? flushDiagnostics() : getDiagnosticStatus(), { timeoutMs: 8000 });
    if (!disposed && version === diagnosticStatusVersion) diagnosticStatus.textContent = diagnosticStatusText(status as Parameters<typeof diagnosticStatusText>[0]);
  } catch {
    if (!disposed && version === diagnosticStatusVersion) diagnosticStatus.textContent = '日志状态暂不可用，可重试或直接导出浏览器中仍可用的记录。';
  }
}
document.querySelector<HTMLButtonElement>('#export-diagnostics')!.addEventListener('click', async event => {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  try { await diagnosticExporter.exportToday({ all: true }); }
  finally { if (!disposed) button.disabled = false; }
});
document.querySelector<HTMLButtonElement>('#flush-diagnostics')!.addEventListener('click', async event => {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  try { await renderDiagnostics(true); }
  finally { if (!disposed) button.disabled = false; }
});

hydrateIcons();
const controlFeedback = attachControlFeedback();
let setupBannerRequired = false;
let setupBannerTarget = '';
let storageSpotlightTimer: number | null = null;
const storagePanel = document.querySelector<HTMLElement>('#storage-section .storage-panel');

function syncSetupBannerVisibility(activeSection = navigation?.current?.() || document.body.dataset.settingsCard || '') {
  setupBanner.hidden = !shouldShowSetupBanner({
    setupRequired: setupBannerRequired,
    targetSection: setupBannerTarget,
    activeSection,
  });
}

function spotlightStorageControl() {
  if (storageSpotlightTimer !== null) {
    window.clearTimeout(storageSpotlightTimer);
    storageSpotlightTimer = null;
  }
  if (storagePanel) {
    storagePanel.classList.add('is-spotlight');
    storageSpotlightTimer = window.setTimeout(() => {
      storagePanel.classList.remove('is-spotlight');
      storageSpotlightTimer = null;
    }, 1600);
  }
  chooseDirectoryButton.focus({ preventScroll: true });
}

let showPromptLibrary: (() => void) | undefined;
let showSkillLibrary: (() => void) | undefined;
const navigation = installSettingsNavigation(document, {
  onShow(id, { source }) {
    syncSetupBannerVisibility(id);
    if(id==='topics-section')showPromptLibrary?.();
    if(id==='skills-section')showSkillLibrary?.();
    if (id === 'storage-section' && source !== 'nav') {
      spotlightStorageControl();
    }
  },
});

const settingsSearch = installSettingsSearch(document, navigation.show);
let pluginManager: Awaited<ReturnType<typeof installPluginSettings>> | undefined;
let pendingPluginTab: 'discover' | undefined;

function onRuntimeMessage(message: unknown) {
  if (disposed || !message || typeof message !== 'object') return;
  const payload = message as { type?: unknown; sectionId?: unknown; pluginTab?: unknown };
  if (payload.type !== 'UNK_FOCUS_OPTIONS_SECTION' || typeof payload.sectionId !== 'string') return;
  navigation.show(payload.sectionId);
  if (payload.sectionId === 'storage-section') {
    spotlightStorageControl();
  } else if (payload.sectionId === 'plugins-section' && payload.pluginTab === 'discover') {
    if (pluginManager) pluginManager.setActiveTab('discover');
    else pendingPluginTab = 'discover';
  }
}
chrome.runtime?.onMessage?.addListener(onRuntimeMessage);
function removeModelById(id: string, { silentStatus = false } = {}) {
  if (accountManaged) return;
  const previousId = activeProfile()?.id;
  modelSelection.remember();
  profileLibrary = profileLibrary.filter((profile) => profile.id !== id);
  const selected = modelSelection.reset(previousId);
  renderLibrary();
  if (selected) {
    applyProfileSettings(selected);
  } else {
    renderModelMeta(null);
  }
  restoreDiscoveredModels();
  markDirty();
  if (!silentStatus) setStatus('已从模型库移除；保存后生效。', 'success');
  void renderStorage();
}

const routes = bindProviderRoutes(profile => {
  modelSelection.remember();
  profileLibrary.push(profile);
  modelSelection.reset(profile.id);
  renderLibrary();
  applyProfileSettings(profile);
  markDirty();
  void renderStorage();
}, markDirty, id => removeModelById(id, { silentStatus: true }));
const optionsGateway = createModelGateway({onAccount:recordUsage});
const resolveOptionsProfile = async () => {
  const [config, session]=await Promise.all([getProviderConfig(), getAccountSession()]);
  if(session?.mode==='account' && session.status!=='active') return null;
  const profile=requestProfile(config);
  if(profile)profile.providerScope=session?.mode==='account'?'account':'local';
  return profile;
};
const promptLibrary = createTemplateLibrary({
  mount:document.querySelector<HTMLElement>('#prompt-library-settings')!,
  owner:()=>accountManaged, gateway:optionsGateway,
  profile:resolveOptionsProfile,
});
showPromptLibrary=()=>{
  showPromptLibrary=undefined;
  promptLibrary.open();
};
if(navigation.current()==='topics-section')showPromptLibrary();

const skillLibrary = createSkillLibrary({storage:chrome.storage.local, locks:navigator.locks, builtins:BUILTIN_SKILLS});
const skillLibraryView = createSkillLibraryView({
  root:document.querySelector<HTMLElement>('#skill-library-settings')!,
  store:skillLibrary,
  getContextKey:()=> 'options',
  getOwner:()=>accountManaged,
  resolveBundledManual:resolveBundledSkillManual,
  manualStore:createLocalManualStore(),
  gateway:optionsGateway,
  profile:resolveOptionsProfile,
});
showSkillLibrary=()=>{
  showSkillLibrary=undefined;
  void skillLibraryView.open();
};
if(navigation.current()==='skills-section')showSkillLibrary();
const disposeSuggestionSettings = installSuggestionSettings({ toggle: document.querySelector<HTMLInputElement>('#next-exploration-enabled')!,
  feedback: document.querySelector<HTMLElement>('#next-exploration-status')!, storage: chrome.storage.local, changes: chrome.storage.onChanged });
const disposeUpdateSettings = installUpdateSettings({ root: document.querySelector<HTMLElement>('#update-section')!, runtime: chrome.runtime });
const fundSettings = installFundSettings(document);
pluginManager = await installPluginSettings(document);
if (pendingPluginTab) {
  pluginManager.setActiveTab(pendingPluginTab);
  pendingPluginTab = undefined;
}
let appearancePreferences = normalizeAppearance({
  version: 1,
  font: document.documentElement.dataset.font,
  bodyFontSize: Number(document.documentElement.dataset.bodyFontSize),
  density: document.documentElement.dataset.density,
  companion: document.documentElement.dataset.companion,
  companionDoze: document.documentElement.dataset.companionDoze !== 'off',
  companionScroll: document.documentElement.dataset.companionScroll !== 'off',
  companionAccents: document.documentElement.dataset.companionAccents !== 'off',
  showContextMeter: document.documentElement.dataset.showContextMeter === 'on',
  accent: document.documentElement.dataset.accent,
  texture: document.documentElement.dataset.texture || (document.documentElement.dataset.grain === 'on' ? 'grain' : 'none'),
  seasonalTheme: document.documentElement.dataset.seasonal,
  leafSeed: Number.parseInt(document.documentElement.style.getPropertyValue('--leaf-seed'), 10),
});
let appearanceSaveQueue = Promise.resolve();
let appearanceRevision = 0;
const companionDetails = document.querySelector<HTMLFieldSetElement>('#companion-details')!;
const reducedCompanionMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
function syncCompanionControls() {
  companionDetails.disabled = appearancePreferences.companion !== 'dynamic' || reducedCompanionMotion.matches;
  for (const control of companionDetails.elements as unknown as Iterable<HTMLInputElement>) control.checked = appearancePreferences[control.dataset.companionSetting as CompanionToggle];
}
reducedCompanionMotion.addEventListener('change', syncCompanionControls);
companionDetails.addEventListener('change', ({ target }) => {
  if ((target as HTMLInputElement).dataset.companionSetting) void updateAppearance({ [(target as HTMLInputElement).dataset.companionSetting!]: (target as HTMLInputElement).checked });
});

const showContextMeterToggle = document.querySelector<HTMLInputElement>('#appearance-show-context-meter');
showContextMeterToggle?.addEventListener('change', () => {
  void updateAppearance({ showContextMeter: showContextMeterToggle.checked });
});

document.querySelector('.seasonal-options')?.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLElement>('[data-appearance-seasonal]');
  if (button) void updateAppearance({ seasonalTheme: button.dataset.appearanceSeasonal });
});

function applySettingsAppearance(value: unknown): void {
  appearancePreferences = applyAppearance(document, value);
  document.querySelector<HTMLSelectElement>('#appearance-font')!.value = appearancePreferences.font;
  document.querySelector<HTMLSelectElement>('#appearance-body-font-size')!.value = String(appearancePreferences.bodyFontSize);
  document.querySelector<HTMLSelectElement>('#appearance-density')!.value = appearancePreferences.density;
  document.querySelector<HTMLSelectElement>('#appearance-texture')!.value = appearancePreferences.texture;
  document.querySelector<HTMLSelectElement>('#appearance-companion')!.value = appearancePreferences.companion;
  if (showContextMeterToggle) showContextMeterToggle.checked = appearancePreferences.showContextMeter;
  syncCompanionControls();
  document.querySelectorAll<HTMLElement>('[data-appearance-texture]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.appearanceTexture === appearancePreferences.texture));
  });
  const reshuffle = document.querySelector<HTMLButtonElement>('#appearance-leaf-reshuffle');
  if (reshuffle) reshuffle.hidden = appearancePreferences.texture !== 'leaves' || appearancePreferences.seasonalTheme !== 'none';
  document.querySelectorAll<HTMLElement>('[data-appearance-accent]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.appearanceAccent === appearancePreferences.accent));
  });
  const seasonalActive = appearancePreferences.seasonalTheme !== 'none';
  document.querySelectorAll<HTMLElement>('[data-appearance-seasonal]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.appearanceSeasonal === appearancePreferences.seasonalTheme));
  });
  document.querySelector('.appearance-texture-fieldset')?.classList.toggle('is-seasonal-overridden', seasonalActive);
  document.querySelector('.appearance-accent-fieldset')?.classList.toggle('is-seasonal-overridden', seasonalActive);
  previewAppearance(document, appearancePreferences);
}

function updateAppearance(update: AppearanceDraft): Promise<void> {
  const revision = ++appearanceRevision;
  appearanceSaving = true;
  const next = normalizeAppearance({ ...appearancePreferences, ...update, version: 1 });
  applySettingsAppearance(next);
  appearanceSaveQueue = appearanceSaveQueue.then(() => withPreferenceLock('interfacePreferences', signal => {
    signal.throwIfAborted();
    return chrome.storage.local.set({ interfacePreferences: next });
  })).then(() => {
    const status = document.querySelector('#appearance-status')!;
    if (revision === appearanceRevision) status.textContent = '外观偏好已自动保存。';
  }).catch(() => {
    const status = document.querySelector('#appearance-status')!;
    if (revision === appearanceRevision) status.textContent = '保存失败，外观仅暂时应用；请重试。';
  }).finally(() => {
    if (revision === appearanceRevision) appearanceSaving = false;
  });
  return appearanceSaveQueue;
}

document.querySelector<HTMLSelectElement>('#appearance-font')?.addEventListener('change', event => { void updateAppearance({ font: (event.target as HTMLSelectElement).value }); });
document.querySelector<HTMLSelectElement>('#appearance-body-font-size')?.addEventListener('change', event => { void updateAppearance({ bodyFontSize: Number((event.target as HTMLSelectElement).value) }); });
document.querySelector<HTMLSelectElement>('#appearance-density')?.addEventListener('change', event => { void updateAppearance({ density: (event.target as HTMLSelectElement).value }); });
function nextLeafSeed() {
  return ((appearancePreferences.leafSeed ?? 0) + 1 + Math.floor(Math.random() * 65535)) % 65536;
}
function selectTexture(texture: string | undefined): void {
  if (texture === 'leaves') void updateAppearance({ texture, leafSeed: nextLeafSeed(), seasonalTheme: 'none' });
  else void updateAppearance({ texture, seasonalTheme: 'none' });
}
document.querySelector<HTMLSelectElement>('#appearance-texture')?.addEventListener('change', event => { selectTexture((event.target as HTMLSelectElement).value); });
document.querySelector('.texture-options')?.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLElement>('[data-appearance-texture]');
  if (button) selectTexture(button.dataset.appearanceTexture);
});
document.querySelector<HTMLButtonElement>('#appearance-leaf-reshuffle')?.addEventListener('click', () => {
  if (appearancePreferences.texture === 'leaves') void updateAppearance({ texture: 'leaves', leafSeed: nextLeafSeed(), seasonalTheme: 'none' });
});
document.querySelector<HTMLSelectElement>('#appearance-companion')!.addEventListener('change', event => { void updateAppearance({ companion: (event.target as HTMLSelectElement).value }); });
document.querySelector('.accent-options')?.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLElement>('[data-appearance-accent]');
  if (button) void updateAppearance({ accent: button.dataset.appearanceAccent, seasonalTheme: 'none' });
});
const pixelClock = createPixelClock(document, document.querySelector('#settings-theme'));
const settingDefaults = installSettingDefaults(document, updateAppearance);
applySettingsAppearance(appearancePreferences);
initTheme();

document.querySelector<HTMLButtonElement>('#settings-theme')?.addEventListener('click', async () => {
  if (pixelClock.toggle()) return;
  const prevTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  const theme = prevTheme === 'dark' ? 'light' : 'dark';
  transitionTheme(document, document.querySelector<HTMLButtonElement>('#settings-theme'), theme);
  try { await chrome.storage.local.set({ theme }); }
  catch {
    applySettingsTheme(prevTheme);
    setStatus('主题保存失败，请重试。', 'error');
  }
});

function renderSaveState() {
  const node = document.querySelector<HTMLElement>('#save-state');
  if (!node) return;
  const draft = savedSettings ? readForm() : null;
  const changes = !accountManaged && savedSettings && draft ? settingsChanges(savedSettings, draft) : null;
  settingsDirty = changes?.dirty ?? false;
  paintSettingsChanges(document, changes, accountManaged);
  const selected = draft?.models.find(model => model.id === draft.selectedModelId);
  renderCapabilities(selected);
  if (accountManaged) {
    document.body.dataset.settingsDirty = 'false';
    node.dataset.state = 'saved';
    node.textContent = '当前由账号登录托管（只读）';
    return;
  }
  const dirty = settingsDirty;
  document.body.dataset.settingsDirty = dirty ? 'true' : 'false';
  node.dataset.state = dirty ? 'dirty' : 'saved';
  node.textContent = !settingsReady ? '正在读取配置…' : dirty ? '有未保存的修改' : hasSavedConfig ? '模型配置已保存' : '配置后保存以开始使用';
}
function markDirty() { if (settingsReady) { settingsRevision += 1; renderSaveState(); } }
renderSaveState();

function setStatus(message: string, kind = '') {
  statusElement.hidden = !message;
  statusElement.textContent = message;
  statusElement.className = `settings-status ${kind}`;
}

function setStorageFeedback(message: string, kind = '') {
  storageFeedback.hidden = !message;
  storageFeedback.textContent = message;
  storageFeedback.className = `inline-feedback ${kind}`;
}

function setResearchFeedback(message: string, kind = '') {
  researchFeedback.hidden = !message;
  researchFeedback.textContent = message;
  researchFeedback.className = `inline-feedback ${kind}`;
}

function setResearchLoading(loading: boolean) {
  detectResearchButton.disabled = loading;
  detectResearchButton.setAttribute('aria-busy', String(loading));
  detectResearchButton.classList.toggle('is-loading', loading);
  detectResearchLabel.textContent = loading ? '检测中…' : '检测接口';
}

const localUserDataSync = installLocalUserDataWatcher({
  fileStore: withUserDataDirectory,
});

const agentSettings = installAgentSettings({ root: document, getSettings: getAgentSettings, saveSettings: saveAgentSettings,
  listGrants: listOriginGrants, revokeGrant: revokeOrigin, storageEvents: chrome.storage.onChanged });

async function renderStorage() {
  void renderDiagnostics();
  const info = await getDirectoryInfo();
  if (info.managedByHelper) {
    storageLocation.textContent = `已由本机助手接管：${info.name || 'D:\\unkai\\data'}`;
    storageStatus.textContent = '已自动配置，无需手动选文件夹，正式对话与分组直接保存到本地数据目录';
    chooseDirectoryButton.lastChild!.textContent = '打开文件夹';
    chooseDirectoryButton.dataset.helperManaged = 'true';
  } else {
    delete chooseDirectoryButton.dataset.helperManaged;
    storageLocation.textContent = info.configured
      ? `已选择：${info.name || '本地文件夹'}`
      : '尚未选择保存位置';
    storageStatus.textContent = info.granted
      ? '正式对话会写入此文件夹，并同步删除对应文件'
      : info.configured
        ? '文件夹授权已失效，请重新选择或授权'
        : '首次使用需授权一个本地文件夹';
    chooseDirectoryButton.lastChild!.textContent = info.configured ? (info.granted ? '更换文件夹' : '恢复权限') : '选择文件夹';
  }
  const hasModel = accountManaged ? profileLibrary.length > 0 : providerConfigUsable({ endpointUrl:form.elements.endpointUrl.value.trim(),
    models:profileLibrary,routes:routes.values() });
  const setupRequired = !info.granted || !hasModel;
  setupBannerRequired = setupRequired;
  setupBannerTarget = !info.granted ? 'storage-section' : (!hasModel ? 'account-section' : '');
  syncSetupBannerVisibility();
  saveButton.disabled = configBusy || accountManaged || !info.granted;
  if (!info.configured) {
    setupBanner.querySelector('strong')!.textContent = '先选择本地对话存储位置';
    setupBanner.querySelector('span')!.textContent = '保存模型前，请先授权一个用于保存正式对话的本地文件夹。';
  } else if (!info.granted) {
    setupBanner.querySelector('strong')!.textContent = '文件夹授权已失效';
    setupBanner.querySelector('span')!.textContent = '请重新点击“选择文件夹”恢复读写权限，再保存模型设置。';
  } else if (!hasModel) {
    setupBanner.querySelector('strong')!.textContent = accountManaged ? '当前账号暂无可用模型' : '选择接入方式开始使用';
    setupBanner.querySelector('span')!.textContent = accountManaged ? '请联系管理员在后台为当前账号分配可用模型，或刷新同步配置。' : '可填写主服务 API 接入，或在「其他服务」为每个模型单独配置地址和密钥。';
  }
  const setupAction = document.querySelector<HTMLAnchorElement>('#setup-action');
  if (setupAction) { setupAction.href = !info.granted ? '#storage-section' : '#account-section'; setupAction.textContent = !info.granted ? '前往本地数据' : (accountManaged ? '账号管理' : '选择接入方式'); }
  return info;
}

function setLoadModelsFeedback(message: string, kind = '') {
  loadModelsFeedback.hidden = !message;
  loadModelsFeedback.textContent = message;
  loadModelsFeedback.className = `inline-feedback ${kind}`;
}

function setLoadModelsLoading(loading: boolean) {
  loadModelsButton.disabled = loading;
  loadModelsButton.setAttribute('aria-busy', String(loading));
  loadModelsButton.classList.toggle('is-loading', loading);
  loadModelsLabel.textContent = loading ? '获取中…' : '获取模型';
}

function markAutofilled(input: HTMLInputElement, value: unknown, autofill: boolean): void {
  input.classList.remove('is-autofilled');
  if (autofill && value !== undefined && value !== null && value !== '') {
    input.classList.add('is-autofilled');
    autofilledFields.add(input);
  }
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  } as Record<string, string>)[character]!);
}

function numberFromField(name: NumericField): number | undefined {
  const value = form.elements[name].value.trim();
  return value === '' ? undefined : Number(value);
}

function findDiscoveredModel(id: string): DiscoveredModel | null {
  return discoveredModels.find((model) => model.id === id) || null;
}

/** The fetched catalog stays intact; the picker shows catalog minus the library,
 * so removing a model makes it available again without re-fetching. */
function availableDiscoveredModels() {
  return modelCatalog.available();
}

function currentCredentials() {
  return credentialForModel(
    form.elements.endpointUrl.value.trim(),
    form.elements.apiKey.value.trim(),
  );
}

function restoreDiscoveredModels() {
  const credentials = currentCredentials();
  if (discoveredCredentials !== credentials) {
    modelsController?.abort(new DOMException('连接信息已变化，请重新获取模型。', 'AbortError'));
    researchController?.abort(new DOMException('连接信息已变化，请重新检测。', 'AbortError'));
    discoveredModels = [];
    modelCatalog.clear();
    hasDiscoveredModels = false;
    discoveredCredentials = credentials;
    renderModelMeta(null);
    renderDiscoveredModels();
    return;
  }
  discoveredModels = availableDiscoveredModels();
  renderDiscoveredModels();
}

function activeProfile() {
  return modelSelection.current();
}

function currentGenerationSettings(): ModelGenerationSettings {
  return {
    kind: modelKind.value === 'image' ? 'image' : 'chat',
    contextLength: numberFromField('contextLength'),
    maxOutputTokens: numberFromField('maxTokens'),
    temperature: numberFromField('temperature'),
    reasoningEnabled: reasoningEnabled.checked,
    visionEnabled: visionEnabled.checked,
    reasoningEffort: reasoningEffort.value || 'default',
  };
}

function applyModelKindVisibility() {
  const isImage = modelKind.value === 'image';
  for (const selector of ['#generation-advanced', '.capability-row']) {
    const node = document.querySelector<HTMLElement>(selector);
    if (node) node.hidden = isImage;
  }
  reasoningEffort.disabled = accountManaged || isImage || !reasoningEnabled.checked;
  reasoningEffortField.hidden = isImage || !reasoningEnabled.checked;
  imageModelHint.hidden = !isImage;
}

function applyProfileSettings(profile: ModelProfile | null, { preserve = false } = {}) {
  if (!profile) return;
  modelKind.value = profile.kind === 'image' ? 'image' : 'chat';
  const previousEffort = reasoningEffort.value;
  if (!preserve) {
    form.elements.contextLength.value = (profile.contextLength ?? '') as string;
    form.elements.maxTokens.value = (profile.maxOutputTokens ?? '') as string;
    form.elements.temperature.value = (profile.temperature ?? '') as string;
  } else if (!form.elements.contextLength.value) {
    form.elements.contextLength.value = (profile.contextLength || '') as string;
  }
  if (preserve && !form.elements.maxTokens.value) {
    form.elements.maxTokens.value = (profile.maxOutputTokens || '') as string;
  }
  markAutofilled(form.elements.contextLength, profile.contextLength, !preserve);
  markAutofilled(form.elements.maxTokens, profile.maxOutputTokens, !preserve);
  markAutofilled(form.elements.temperature, profile.temperature, !preserve);
  reasoningEnabled.disabled = accountManaged;
  visionEnabled.disabled = accountManaged;
  if (!preserve) {
    reasoningEnabled.checked = profile.supportsReasoning!;
    visionEnabled.checked = profile.supportsVision!;
  }
  document.querySelector<HTMLElement>('#reasoning-hint')!.textContent = profile.supportsReasoning === null
    ? '服务商未声明思考能力；支持时可手动开启'
    : '按服务商实际能力设置；开启后可切换思考强度';
  document.querySelector<HTMLElement>('#vision-hint')!.textContent = profile.supportsVision === null
    ? '服务商未声明视觉能力；支持时可手动开启'
    : '按服务商实际能力设置；开启后可发送图片';
  const efforts = profile.reasoningEfforts?.length ? profile.reasoningEfforts : ['low', 'medium', 'high'];
  const selected = preserve
    ? (previousEffort || profile.reasoningDefaultEffort || 'default')
    : (profile.reasoningDefaultEffort || 'default');
  reasoningEffort.innerHTML = '<option value="default">跟随服务商默认</option>' + efforts
    .map((effort) => `<option value="${escapeHtml(effort)}">${escapeHtml(effort)}</option>`).join('');
  reasoningEffort.value = ['default', ...efforts].includes(selected) ? selected : 'default';
  applyModelKindVisibility();
  renderParametersModelName(profile);
}
function moveLibraryModel(fromIndex: number, toIndex: number): boolean {
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return false;
  if (fromIndex < 0 || fromIndex >= profileLibrary.length || toIndex < 0 || toIndex >= profileLibrary.length || fromIndex === toIndex) {
    return false;
  }
  modelSelection.remember();
  const [moved] = profileLibrary.splice(fromIndex, 1);
  profileLibrary.splice(toIndex, 0, moved!);
  renderLibrary();
  markDirty();
  setStatus('已调整模型顺序（首个对话模型为新对话默认模型）；保存后生效。', 'success');
  return true;
}

function renderLibrary() {
  routes.refresh(profileLibrary);
  const selectedProfile = activeProfile();
  const selectedId = selectedProfile?.id;
  const total = profileLibrary.length;
  modelLibrary.innerHTML = profileLibrary.map((profile, index) => `
    <article class="library-item ${profile.id === selectedId ? 'is-selected' : ''}" data-library-model-id="${escapeHtml(profile.id)}" data-library-index="${index}" draggable="${total > 1 && !accountManaged ? 'true' : 'false'}" tabindex="0" role="button" aria-label="${accountManaged ? '查看模型' : '编辑模型'} ${escapeHtml(profile.name)}">
      ${total > 1 && !accountManaged ? '<span class="library-drag-handle" aria-hidden="true" title="拖动调整顺序">⋮⋮</span>' : ''}
      <div class="library-item-body"><strong>${escapeHtml(profile.name)}</strong><span class="library-kind${profile.kind === 'image' ? ' is-image' : ''}">${profile.kind === 'image' ? '生图' : '对话'}</span><div class="model-capabilities">${capabilitiesMarkup(profile)}</div><small>${escapeHtml(profile.id)} · ${profile.kind === 'image' ? '生图模型，不参与对话' : profile.contextLength ? `${Number(profile.contextLength).toLocaleString('zh-CN')} 上下文` : '上下文跟随服务商'}</small></div>
      <div class="library-actions">
        ${total > 1 ? `<div class="library-order-group" role="group" aria-label="调整顺序">
          <button class="library-move" type="button" data-move-model="${escapeHtml(profile.id)}" data-move-dir="-1" aria-label="上移 ${escapeHtml(profile.name)}" title="上移"${accountManaged || index === 0 ? ' disabled' : ''}>${icon('chevron-up')}</button>
          <button class="library-move" type="button" data-move-model="${escapeHtml(profile.id)}" data-move-dir="1" aria-label="下移 ${escapeHtml(profile.name)}" title="下移"${accountManaged || index === total - 1 ? ' disabled' : ''}>${icon('chevron-down')}</button>
        </div>` : ''}
        <span class="library-current">${accountManaged ? (profile.id === selectedId ? '查看中' : '查看') : (profile.id === selectedId ? '编辑中' : '编辑')}</span>
        <button class="library-remove" type="button" data-model-id="${escapeHtml(profile.id)}" aria-label="移除 ${escapeHtml(profile.name)}"${accountManaged ? ' disabled' : ''}>${icon('trash')}</button>
      </div>
    </article>`).join('') || emptyState({ symbol: 'layers', title: '还没有添加模型', hint: '填写服务连接，获取列表后即可添加。' });
  renderParametersModelName(selectedProfile);
  renderImageModelSelect();
}

function renderImageModelSelect() {
  const imageModels = profileLibrary.filter((profile) => profile.kind === 'image');
  const previous = imageModelSelect.value;
  imageModelSelect.innerHTML = '<option value="">未配置</option>'
    + imageModels.map((profile) => `<option value="${escapeHtml(profile.id)}">${escapeHtml(profile.name)}</option>`).join('');
  imageModelSelect.value = imageModels.some((profile) => profile.id === previous) ? previous : '';
  imageModelSelect.disabled = accountManaged || !imageModels.length;
}

function capabilitiesMarkup(profile: ModelProfile) {
  if (profile.kind === 'image') return '';
  return capabilityLabels(profile).map(label => `<span>${label}</span>`).join('');
}

function renderCapabilities(profile?: ModelProfile) {
  const markup = profile ? capabilitiesMarkup(profile) : '';
  const cards = [document.getElementById('parameters-capabilities'),
    modelLibrary.querySelector('.is-selected .model-capabilities')];
  for (const node of cards) {
    if (node && node.innerHTML !== markup) node.innerHTML = markup;
  }
}

function renderParametersModelName(profile: ModelProfile | null) {
  parametersModelName.hidden = !profile;
  parametersModelName.textContent = profile ? `正在编辑：${profile.name}` : '';
}
function renderModelMeta(model: DiscoveredModel | null | undefined) {
  modelMeta.hidden = !model;
  if (!model) return;
  const details = [model.description, model.contextLength ? `上下文 ${Number(model.contextLength).toLocaleString(`zh-CN`)}` : ``, model.maxOutputTokens ? `输出 ${Number(model.maxOutputTokens).toLocaleString(`zh-CN`)}` : ``, model.temperature !== undefined && model.temperature !== null ? `Temperature ${model.temperature}` : ``, ...capabilityLabels(model)].filter(Boolean);
  modelMeta.innerHTML = `<strong>${escapeHtml(model.name)}</strong><span>${escapeHtml(model.id)}</span><small>${escapeHtml(details.join(` · `))}</small>`;
}


function addDiscoveredModel(model: DiscoveredModel) {
  modelSelection.remember();
  const profile = normalizeProfile({
    ...model,
    maxOutputTokens: model.maxOutputTokens || model.maxTokens,
    reasoningEnabled: model.supportsReasoning,
    visionEnabled: model.supportsVision,
  });
  if (!profile) return;
  profile.temperature = model.temperature ?? null;
  const exists = profileLibrary.some((item) => item.id === profile.id);
  if (exists) {
    profileLibrary = profileLibrary.map((item) => item.id === profile.id ? profile : item);
  } else {
    profileLibrary.push(profile);
  }
  modelSelection.reset(profile.id);
  renderLibrary();
  applyProfileSettings(profile);
  renderParametersModelName(profile);
  markDirty();
  setStatus(exists ? `已更新模型：${profile.name}` : `已添加模型：${profile.name}`, 'success');
  renderStorage();
}

function renderDiscoveredModels() {
  if (!discoveredModels.length) {
    modelSelect.innerHTML = '<option value="">' + (hasDiscoveredModels ? '已获取的模型均已加入' : '请先获取模型列表') + '</option>';
    modelSelect.disabled = true;
    addModelButton.disabled = true;
    return;
  }
  modelSelect.innerHTML = '<option value="">选择要添加的模型</option>' + discoveredModels.map((model) => {
      const tags = capabilityLabels(model).join(' / ');
      return `<option value="${escapeHtml(model.id)}">${escapeHtml(`${model.name}${model.name !== model.id ? ` · ${model.id}` : ''}${tags ? ` · ${tags}` : ''}`)}</option>`;
    }).join('');
  modelSelect.disabled = accountManaged || !discoveredModels.length;
  addModelButton.disabled = accountManaged || !modelSelect.value;
  if (discoveredModels.length) {
    modelSelect.selectedIndex = 0;
    renderModelMeta(findDiscoveredModel(modelSelect.value) || discoveredModels[0]);
  }
}

async function loadModels({ quiet = false } = {}) {
  const endpointUrl = form.elements.endpointUrl.value.trim();
  if (!endpointUrl) {
    form.elements.endpointUrl.setAttribute('aria-invalid', 'true');
    throw new Error('请先填写 API Base URL。');
  }
  try {
    const url = new URL(endpointUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
  } catch {
    form.elements.endpointUrl.setAttribute('aria-invalid', 'true');
    throw new Error('API Base URL 需为有效的 HTTP 或 HTTPS 地址。');
  }
  setLoadModelsLoading(true);
  setLoadModelsFeedback('');
  const controller = new AbortController();
  modelsController = controller;
  const credentials = currentCredentials();
  if (!quiet) setStatus('正在读取模型列表…', 'testing');
  try {
    const options = {
      endpointUrl,
      apiKey: form.elements.apiKey.value.trim(),
      signal: controller.signal,
    };
    let allModels: DiscoveredModel[];
    try {
      allModels = await fetchModels(options);
    } catch (error) {
      controller.signal.throwIfAborted();
      // Some OpenAI-compatible servers expose /models at the origin instead of
      // under /v1. Retry that common shape once, without hiding other errors.
      if (!/\b404\b|not found/i.test((error as Error).message || '')) throw error;
      const origin = endpointUrl.replace(/\/+$/, '').replace(/\/v1(?:\/(?:chat\/completions|models))?$/i, '');
      allModels = await fetchModels({ ...options, endpointUrl: origin });
    }
    controller.signal.throwIfAborted();
    if (disposed || credentials !== currentCredentials()) throw new DOMException('连接信息已变化，请重新获取模型。', 'AbortError');
    modelCatalog.set(allModels);
    discoveredModels = availableDiscoveredModels();
    hasDiscoveredModels = true;
    discoveredCredentials = credentials;
    renderDiscoveredModels();
    const withParameters = allModels.filter((model) => model.contextLength || model.maxOutputTokens || (model.temperature !== undefined && model.temperature !== null)).length;
    const message = `已获取 ${allModels.length} 个模型${withParameters ? `，其中 ${withParameters} 个带生成参数` : ''}。选择后添加到模型库。`;
    setStatus(message, 'success');
    setLoadModelsFeedback(message, 'success');
    navigation.show('models-section');
    return allModels;
  } finally {
    if (modelsController === controller) { modelsController = null; if (!disposed) setLoadModelsLoading(false); }
  }
}

function readForm() {
  return {
    version: 5,
    routes:routes.values(),
    endpointUrl: form.elements.endpointUrl.value.trim(),
    apiKey: form.elements.apiKey.value.trim(),
    webSearchEndpoint: form.elements.webSearchEndpoint.value.trim() || 'web_search',
    webFetchEndpoint: form.elements.webFetchEndpoint.value.trim() || 'web_fetch',
    webSearchEnabled: webResearchEnabled.checked,
    webFetchEnabled: webResearchEnabled.checked,
    temperature: numberFromField('temperature'),
    contextLength: numberFromField('contextLength'),
    maxTokens: numberFromField('maxTokens'),
    selectedModelId: activeProfile()?.id || profileLibrary[0]?.id || '',
    selectedModelName: activeProfile()?.name || profileLibrary[0]?.name || '',
    selectedEffort: reasoningEffort.value || 'default',
    selectedImageModelId: imageModelSelect.value || '',
    models: profileLibrary.map((profile) => {
      if (profile.id !== activeProfile()?.id) return profile;
      return updateModelDraft(profile, currentGenerationSettings());
    }),
  };
}

function validate(config: TestConfig): void {
  form.querySelectorAll('[aria-invalid]').forEach((input) => input.removeAttribute('aria-invalid'));
  if (!config.models.length) {
    navigation.show('models-section');
    throw new Error('请先获取模型并添加到模型库。');
  }
  if (!providerConfigUsable(config)) {
    if (!config.endpointUrl) {
      navigation.show('providers-section');
      throw new Error('请填写主服务 API Base URL，或为模型库中的每个模型配置独立服务。');
    }
    form.elements.endpointUrl.setAttribute('aria-invalid', 'true');
    navigation.show('connection-section');
    throw new Error('请核对 API Base URL，或检查每个独立服务模型是否都有唯一有效的服务路由。');
  }
  for (const [name, label] of [['webSearchEndpoint', '搜索接口名'], ['webFetchEndpoint', '抓取接口名']] as const) {
    if (config[name] && (!/^[a-z0-9][a-z0-9_./-]*$/i.test(config[name]) || config[name].includes('..'))) {
      form.elements[name]?.setAttribute('aria-invalid', 'true');
      navigation.show('research-section');
      revealSetting(form.elements[name]);
      throw new Error(`${label}只能包含路径字符，且不能包含 ..。`);
    }
  }
  try { validateModelGeneration(config); }
  catch (error) {
    if ((error as { modelId: string }).modelId && (error as { modelId: string }).modelId !== activeProfile()?.id) {
      const profile = modelSelection.select((error as { modelId: string }).modelId);
      if (profile) { applyProfileSettings(profile); renderLibrary(); }
    }
    const field = form.elements[(error as { field: NumericField }).field as NumericField];
    field?.setAttribute('aria-invalid', 'true');
    navigation.show('parameters-section');
    if (field) revealSetting(field);
    renderSaveState();
    throw error;
  }
}

async function persist({ quiet = false } = {}) {
  const revision = settingsRevision;
  const config = readForm();
  validate(config);
  const saved = await saveProviderConfig(config);
  hasSavedConfig = true;
  savedSettings = config;
  if (settingsRevision === revision) profileLibrary = saved.models;
  renderSaveState();
  if (!quiet) setStatus(settingsRevision === revision ? '设置已保存，可以在侧边栏切换模型和强度。' : '已保存刚才提交的配置；新的修改仍未保存。', 'success');
  return saved;
}

form.addEventListener('submit', async (event) => {
  if (accountManaged) { event.preventDefault(); return; }
  event.preventDefault();
  if (configBusy) return;
  configBusy = true;
  saveButton.disabled = testButton.disabled = true;
  try {
    const storage = await getDirectoryInfo();
    if (!storage.granted) {
      setStorageFeedback('请先选择并授权本地对话存储文件夹，再保存设置。', 'error');
      setupBannerRequired = true;
      setupBannerTarget = 'storage-section';
      navigation.show('storage-section');
      syncSetupBannerVisibility('storage-section');
      return;
    }
    await persist();
  } catch (error) {
    setStatus((error as Error).message || '设置保存失败，请重试。', 'error');
  } finally {
    configBusy = false;
    testButton.disabled = false;
    saveButton.disabled = accountManaged || !(await getDirectoryInfo()).granted;
  }
});

loadModelsButton.addEventListener('click', async () => {
  try {
    await loadModels();
  } catch (error) {
    const message = (error as Error).name === 'AbortError' ? '获取模型已取消。' : (error as Error).message || '获取模型失败。';
    setStatus(message, 'error');
    setLoadModelsFeedback(message, 'error');
  }
});

detectResearchButton.addEventListener('click', async () => {
  const selected = activeProfile();
  const selectedRoute = selected ? routes.values().find(route => route.id === selected.id) : undefined;
  const endpointUrl = selectedRoute?.endpointUrl || form.elements.endpointUrl.value.trim();
  const apiKey = selectedRoute?.apiKey ?? form.elements.apiKey.value.trim();
  if (!endpointUrl) {
    navigation.show('providers-section');
    setResearchFeedback('请先为当前模型配置独立服务地址，或填写主服务 API Base URL。', 'error');
    return;
  }
  researchController?.abort();
  const controller = new AbortController();
  researchController = controller;
  const credentials = credentialForModel(endpointUrl, apiKey);
  const selectedModelId = selected?.id || '';
  const endpointNames = [webSearchEndpoint.value, webFetchEndpoint.value].join('\u0000');
  setResearchLoading(true);
  setResearchFeedback('正在检测搜索与抓取接口…', 'testing');
  try {
    const result = await probeResearchCapabilities({
      endpointUrl,
      apiKey,
      webSearchEndpoint: form.elements.webSearchEndpoint.value.trim() || 'web_search',
      webFetchEndpoint: form.elements.webFetchEndpoint.value.trim() || 'web_fetch',
      signal: controller.signal,
    });
    controller.signal.throwIfAborted();
    const current = activeProfile();
    const currentRoute = current ? routes.values().find(route => route.id === current.id) : undefined;
    const currentEndpoint = currentRoute?.endpointUrl || form.elements.endpointUrl.value.trim();
    const currentKey = currentRoute?.apiKey ?? form.elements.apiKey.value.trim();
    if (disposed || selectedModelId !== (current?.id || '') || credentials !== credentialForModel(currentEndpoint, currentKey)
      || endpointNames !== [webSearchEndpoint.value, webFetchEndpoint.value].join('\u0000')) {
      throw new DOMException('检测期间配置已变化，请重新检测。', 'AbortError');
    }
    if (result.search.supported) {
      form.elements.webSearchEndpoint.value = result.search.endpointName;
      form.elements.webSearchEndpoint.classList.add('is-autofilled');
    }
    if (result.fetch.supported) {
      form.elements.webFetchEndpoint.value = result.fetch.endpointName;
      form.elements.webFetchEndpoint.classList.add('is-autofilled');
    }
    const lines = [
      result.search.supported
        ? `搜索可用：${result.search.endpointName}（${result.search.message}）`
        : `未检测到搜索接口。最后尝试 ${result.search.endpointName}：${result.search.message}`,
      result.fetch.supported
        ? `抓取可用：${result.fetch.endpointName}（${result.fetch.message}）`
        : `未检测到抓取接口。最后尝试 ${result.fetch.endpointName}：${result.fetch.message}`,
    ];
    if (result.search.tried?.length > 1) lines.push(`搜索已尝试：${result.search.tried.map(item => item.endpointName).join('、')}`);
    if (result.fetch.tried?.length > 1) lines.push(`抓取已尝试：${result.fetch.tried.map(item => item.endpointName).join('、')}`);
    const either = result.search.supported || result.fetch.supported;
    if (either) markDirty();
    setResearchFeedback(lines.join('\n'), either ? 'success' : 'error');
    setStatus(either ? '联网能力检测完成。可保存设置，也可手动填写中转站接口名。' : '没有检测到联网接口；可手动填写接口名后再检测。', either ? 'success' : 'error');
  } catch (error) {
    if (!disposed) setResearchFeedback((error as Error).name === 'AbortError' ? '配置已变化或检测已取消，请重新检测。' : (error as Error).message || '联网能力检测失败。', 'error');
  } finally {
    if (researchController === controller) { researchController = null; if (!disposed) setResearchLoading(false); }
  }
});

modelSelect.addEventListener('change', () => {
  if (discoveredModels.length) {
    addModelButton.disabled = accountManaged || !modelSelect.value;
  }
  const discovered = findDiscoveredModel(modelSelect.value);
  if (discovered) {
    renderModelMeta(discovered);
    return;
  }
  renderModelMeta(null);
});

addModelButton.addEventListener('click', () => {
  const model = findDiscoveredModel(modelSelect.value);
  if (!model) return;
  addDiscoveredModel(model);
  restoreDiscoveredModels();
});

chooseDirectoryButton.addEventListener('click', async () => {
  if (chooseDirectoryButton.dataset.helperManaged === 'true') {
    chooseDirectoryButton.disabled = true;
    try {
      await openNativeHelperFolder('data');
    } catch (error) {
      setStorageFeedback((error as Error).message || '无法打开本地数据文件夹。', 'error');
    } finally {
      chooseDirectoryButton.disabled = false;
    }
    return;
  }
  chooseDirectoryButton.disabled = true;
  setStorageFeedback('正在等待文件夹授权…', 'testing');
  try {
    const organizationSync: { result: Awaited<ReturnType<typeof syncConversationOrganizationWithDirectory>> | null } = { result: null };
    const userDataSync: { result: Awaited<ReturnType<typeof syncLocalUserDataWithDirectory>> | null } = { result: null };
    const info = await chooseConversationDirectory({
      async beforeNotify(handle, sameDirectory) {
        try {
          organizationSync.result = await syncConversationOrganizationWithDirectory({ directoryHandle: handle, preferFile: !sameDirectory });
        } catch {
          // A damaged organization.json must not block choosing the folder.
        }
        try {
          userDataSync.result = await syncLocalUserDataWithDirectory({ directoryHandle: handle, preferFile: !sameDirectory });
        } catch {
          // A damaged user-data.json must not block choosing the folder.
        }
      },
    });
    await refreshDirectoryMeta();
    const restoredCount = organizationSync.result?.action === 'restored-from-file'
      ? organizationSync.result.snapshot.groups.length
      : 0;
    const restoredDataCount = userDataSync.result?.restoredKeys.length ?? 0;
    const skipped = userDataSync.result?.invalidKeys || [];
    if (userDataSync.result?.recoveryPending && !userDataSync.result.readFailed && !skipped.length) {
      setStorageFeedback('用户数据恢复期间浏览器记录发生变化，已保留文件和浏览器记录。请重新选择文件夹核对。', 'error');
      await renderStorage();
      return;
    }
    if (userDataSync.result?.writeFailed) {
      setStorageFeedback(`已选择“${info.name}”，但写入 user-data.json 失败。请检查文件夹权限和可用空间后重试。`, 'error');
      await renderStorage();
      return;
    }
    if (!userDataSync.result || userDataSync.result.readFailed || skipped.length) {
      const reason = skipped.length ? '已跳过损坏的项目（' + skipped.join('、') + '）' : '未能读取本机用户数据';
      setStorageFeedback(`已选择“${info.name}”。${reason}，已保留对应的浏览器记录。请检查 user-data.json 后重新同步。`, 'error');
      await renderStorage();
      return;
    }
    const restoredNotes = [
      ...(restoredCount > 0 ? [`${restoredCount} 个历史分组`] : []),
      ...(restoredDataCount > 0 ? [`${restoredDataCount} 项收藏与偏好`] : []),
    ];
    setStorageFeedback(
      restoredNotes.length > 0
        ? `已选择“${info.name}”，已从本地恢复 ${restoredNotes.join('、')}；正式对话保存到 conversations/。`
        : `已选择“${info.name}”，正式对话保存到 conversations/，分组与收藏/记忆同步到本目录。`,
      'success',
    );
    await renderStorage();
  } catch (error) {
    if ((error as Error).name !== 'AbortError') setStorageFeedback((error as Error).message || '文件夹选择或授权失败。', 'error');
    else setStorageFeedback('');
  } finally {
    chooseDirectoryButton.disabled = false;
  }
});

modelLibrary.addEventListener('click', (event) => {
  const moveBtn = (event.target as Element).closest<HTMLElement>('[data-move-model]');
  if (moveBtn) {
    if (accountManaged) return;
    event.stopPropagation();
    const id = moveBtn.dataset.moveModel;
    const dir = Number(moveBtn.dataset.moveDir);
    const fromIndex = profileLibrary.findIndex((profile) => profile.id === id);
    if (fromIndex >= 0 && (dir === -1 || dir === 1)) {
      moveLibraryModel(fromIndex, fromIndex + dir);
    }
    return;
  }
  const button = (event.target as Element).closest<HTMLElement>('[data-model-id]');
  if (button?.dataset.modelId) {
    removeModelById(button.dataset.modelId);
    return;
  }
  const card = (event.target as Element).closest<HTMLElement>('[data-library-model-id]');
  if (!card) return;
  const profile = modelSelection.select(card.dataset.libraryModelId);
  if (!profile) return;
  applyProfileSettings(profile);
  renderParametersModelName(profile);
  renderLibrary();
  markDirty();
  setStatus(`正在编辑：${profile.name}。参数修改后保存即可生效。`, 'success');
  navigation.show('parameters-section');
});

modelLibrary.addEventListener('keydown', (event) => {
  if (!['Enter', ' '].includes(event.key)) return;
  const card = (event.target as Element).closest<HTMLElement>('[data-library-model-id]');
  if (!card || (event.target as Element).closest<HTMLElement>('button')) return;
  event.preventDefault();
  card.click();
});

let draggingModelIndex = -1;

function clearLibraryDropHints() {
  modelLibrary.querySelectorAll('.is-dragging, .is-drop-before, .is-drop-after').forEach((el) => {
    el.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
  });
}

modelLibrary.addEventListener('dragstart', (event) => {
  const card = (event.target as Element).closest<HTMLElement>('[data-library-model-id]');
  if (accountManaged || !card || profileLibrary.length <= 1) {
    event.preventDefault();
    return;
  }
  draggingModelIndex = Number(card.dataset.libraryIndex);
  card.classList.add('is-dragging');
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', card.dataset.libraryModelId || '');
  }
});

modelLibrary.addEventListener('dragover', (event) => {
  if (draggingModelIndex < 0) return;
  const card = (event.target as Element).closest<HTMLElement>('[data-library-model-id]');
  if (!card) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  const targetIndex = Number(card.dataset.libraryIndex);
  if (targetIndex === draggingModelIndex) {
    modelLibrary.querySelectorAll('.is-drop-before, .is-drop-after').forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after'));
    return;
  }
  const rect = card.getBoundingClientRect();
  const after = event.clientY > rect.top + rect.height / 2;
  modelLibrary.querySelectorAll('.is-drop-before, .is-drop-after').forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after'));
  card.classList.add(after ? 'is-drop-after' : 'is-drop-before');
});

modelLibrary.addEventListener('drop', (event) => {
  if (draggingModelIndex < 0) return;
  const card = (event.target as Element).closest<HTMLElement>('[data-library-model-id]');
  if (!card) {
    clearLibraryDropHints();
    draggingModelIndex = -1;
    return;
  }
  event.preventDefault();
  const rect = card.getBoundingClientRect();
  const after = event.clientY > rect.top + rect.height / 2;
  let targetIndex = Number(card.dataset.libraryIndex);
  if (after) targetIndex += 1;
  if (draggingModelIndex < targetIndex) targetIndex -= 1;
  const from = draggingModelIndex;
  clearLibraryDropHints();
  draggingModelIndex = -1;
  moveLibraryModel(from, Math.max(0, Math.min(profileLibrary.length - 1, targetIndex)));
});

modelLibrary.addEventListener('dragend', () => {
  clearLibraryDropHints();
  draggingModelIndex = -1;
});

testButton.addEventListener('click', async () => {
  if (configBusy) return;
  configBusy = true;
  testButton.disabled = true;
  saveButton.disabled = true;
  setStatus('正在测试当前模型，不会读取或发送网页内容…', 'testing');
  const revision = settingsRevision;
  testController = new AbortController();
  const timeout = setTimeout(() => testController!.abort(), 45000);
  try {
    const savedConfig = accountManaged ? await getAccountTestConfig() : readForm();
    validate(savedConfig);
    const selectedProfile = savedConfig.models.find(model=>model.id === savedConfig.selectedModelId) || savedConfig.models[0];
    const route = savedConfig.routes?.find(item=>item.id===selectedProfile?.id);
    const config = route?{...savedConfig,endpointUrl:route.endpointUrl,apiKey:route.apiKey}:savedConfig;
    if (selectedProfile?.kind === 'image') {
      const probeHeaders: Record<string, string> = { Accept: 'application/json' };
      if (config.apiKey) probeHeaders.Authorization = `Bearer ${config.apiKey}`;
      const probe = await fetch(resolveApiUrl(config.endpointUrl, 'models'), { method: 'GET', headers: probeHeaders, signal: testController.signal });
      if (!probe.ok) throw new Error(`连接失败（HTTP ${probe.status}）。生图模型仅探测端点，不实际生图。`);
      if (!disposed) setStatus('连接成功，服务已响应。生图能力将在首次使用时验证，测试不实际生图。', 'success');
      return;
    }
    const profile = selectedProfile;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
    const response = await fetch(resolveApiUrl(config.endpointUrl, 'chat'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: route?.remote || profile!.id,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        stream: false,
        max_tokens: Math.min(32, profile!.maxOutputTokens || 32),
        ...(config.temperature === undefined ? {} : { temperature: config.temperature }),
        ...(profile!.supportsReasoning && config.selectedEffort && config.selectedEffort !== 'default'
          ? { reasoning_effort: config.selectedEffort }
          : {}),
      }),
      signal: testController.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      const detail = text.replaceAll(config.apiKey || '\u0000', '[redacted]').replace(/\s+/g, ' ').slice(0, 500);
      throw new Error(`连接失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`);
    }
    const payload = JSON.parse(text);
    if (payload.error) throw new Error(payload.error.message || '服务返回了错误。');
    if (!disposed) setStatus(settingsRevision === revision ? '连接成功，模型服务已响应。测试不会保存修改。' : '刚才提交的配置连接成功；当前的新修改尚未测试。', 'success');
  } catch (error) {
    setStatus((error as Error).name === 'AbortError' ? '连接测试超时，请检查网络与服务地址后重试。' : (error as Error).message || '连接测试失败，请检查配置。', 'error');
  } finally {
    configBusy = false;
    clearTimeout(timeout);
    testController = null;
    testButton.disabled = false;
    saveButton.disabled = accountManaged || !(await getDirectoryInfo()).granted;
  }
});

document.querySelector<HTMLButtonElement>('#toggle-key')!.addEventListener('click', (event) => {
  if (accountManaged) return;
  const input = document.querySelector<HTMLInputElement>('#api-key')!;
  const visible = input.type === 'text';
  input.type = visible ? 'password' : 'text';
  (event.currentTarget as HTMLButtonElement).innerHTML = icon(visible ? 'eye' : 'eye-off');
  (event.currentTarget as HTMLButtonElement).setAttribute('aria-label', visible ? '显示 API Key' : '隐藏 API Key');
  (event.currentTarget as HTMLButtonElement).title = visible ? '显示 API Key' : '隐藏 API Key';
});

reasoningEnabled.addEventListener('change', () => {
  applyModelKindVisibility();
});

modelKind.addEventListener('change', () => {
  if (accountManaged) return;
  modelSelection.remember();
  applyModelKindVisibility();
  renderLibrary();
  markDirty();
});

form.addEventListener('input', event => { setStatus(''); if (event.target !== modelSelect) markDirty(); });
form.elements.endpointUrl.addEventListener('input', restoreDiscoveredModels);
form.elements.apiKey.addEventListener('input', restoreDiscoveredModels);
for (const field of [webSearchEndpoint, webFetchEndpoint]) field.addEventListener('input', () => researchController?.abort());
form.addEventListener('input', (event) => {
  if (autofilledFields.has(event.target as Element)) {
    (event.target as Element).classList.remove('is-autofilled');
    autofilledFields.delete(event.target as Element);
  }
});
window.addEventListener('pagehide', () => {
  settingsSearch.dispose();
  settingDefaults.dispose();
  controlFeedback.dispose();
  reducedCompanionMotion.removeEventListener('change', syncCompanionControls);
  disposed = true;
  if (storageSpotlightTimer !== null) {
    window.clearTimeout(storageSpotlightTimer);
    storageSpotlightTimer = null;
  }
  chrome.runtime?.onMessage?.removeListener(onRuntimeMessage);
  diagnosticExporter.dispose();
  removeRuntimeDiagnostics();
  void flushDiagnostics();
  testController?.abort();
  modelsController?.abort();
  researchController?.abort();
  navigation.dispose();
  agentSettings.dispose();
  skillLibraryView.dispose();
  skillLibrary.dispose();
  disposeSuggestionSettings();
  disposeUpdateSettings();
  fundSettings.dispose();
  pluginManager?.dispose();
  accountSettings?.dispose();
  localUserDataSync.dispose();
});

let accountSettings: ReturnType<typeof installAccountSettings> | null = null;
let syncingAccountOptions = false;

async function getAccountTestConfig() {
  const saved = await getProviderConfig();
  if (!saved || !providerConfigUsable(saved)) {
    throw new Error('当前账号尚未同步到可用模型，请先点击“立即同步配置”。');
  }
  const selectedProfile = activeProfile() || saved.models?.[0];
  return {
    ...saved,
    selectedModelId: selectedProfile?.id || saved.selectedModelId,
    selectedEffort: reasoningEffort.value || saved.selectedEffort,
  };
}

async function loadProviderConfigIntoForm() {
  const prevCreds = currentCredentials();
  const config = await getProviderConfig();
  if (config) {
    hasSavedConfig = true;
    form.elements.endpointUrl.value = accountManaged ? '' : (config.endpointUrl || '');
    form.elements.apiKey.value = accountManaged ? '' : (config.apiKey || '');
    form.elements.webSearchEndpoint.value = config.webSearchEndpoint || 'web_search';
    form.elements.webFetchEndpoint.value = config.webFetchEndpoint || 'web_fetch';
    webResearchEnabled.checked = config.webSearchEnabled !== false || config.webFetchEnabled !== false;
    form.elements.temperature.value = (config.temperature ?? '') as string;
    form.elements.contextLength.value = (config.contextLength ?? '') as string;
    form.elements.maxTokens.value = (config.maxTokens ?? '') as string;
    routes.reset(config.routes);
    profileLibrary = config.models || [];
    modelSelection.reset(config.selectedModelId);
    const nextCreds = currentCredentials();
    if (discoveredCredentials !== nextCreds) {
      discoveredModels = [];
      hasDiscoveredModels = false;
    }
    discoveredCredentials = nextCreds;
    renderLibrary();
    imageModelSelect.value = config.selectedImageModelId || '';
    const profile = activeProfile() || profileLibrary[0];
    if (profile) {
      applyProfileSettings(profile);
      reasoningEffort.value = config.selectedEffort || profile.reasoningDefaultEffort || 'default';
    } else {
      modelKind.value = 'chat';
      reasoningEnabled.checked = false;
      visionEnabled.checked = false;
      reasoningEffort.value = 'default';
      applyModelKindVisibility();
      renderParametersModelName(null);
      renderModelMeta(null);
    }
  } else {
    hasSavedConfig = false;
    form.elements.endpointUrl.value = '';
    form.elements.apiKey.value = '';
    form.elements.webSearchEndpoint.value = 'web_search';
    form.elements.webFetchEndpoint.value = 'web_fetch';
    webResearchEnabled.checked = true;
    form.elements.temperature.value = '';
    form.elements.contextLength.value = '';
    form.elements.maxTokens.value = '';
    routes.reset();
    profileLibrary = [];
    modelSelection.reset('');
    if (prevCreds || discoveredCredentials) {
      discoveredModels = [];
      hasDiscoveredModels = false;
      discoveredCredentials = '';
    }
    renderLibrary();
    imageModelSelect.value = '';
    modelKind.value = 'chat';
    reasoningEnabled.checked = false;
    visionEnabled.checked = false;
    reasoningEffort.value = 'default';
    applyModelKindVisibility();
    renderParametersModelName(null);
    renderModelMeta(null);
  }
  renderDiscoveredModels();
  // Capture the controls as presented (including legacy selection and defaults).
  savedSettings = readForm();
  renderSaveState();
}

function applyAccountManagedState(session: AccountSession | null): void {
  accountManaged = session?.mode === 'account';
  routes.managed(accountManaged);
  const managedBanner = document.querySelector<HTMLElement>('#account-managed-banner');
  if (managedBanner) {
    managedBanner.hidden = !accountManaged;
    const bannerText = managedBanner.querySelector('span');
    if (bannerText && accountManaged) {
      if (session?.status === 'disabled') {
        bannerText.textContent = '当前账号已被管理员停用，以下模型参数仅作只读预览；请重新登录、切回 API 接入或联系管理员恢复。';
      } else if (session?.status === 'expired') {
        bannerText.textContent = '当前账号登录已失效，以下模型参数仅作只读预览；请在上方重新登录或切回 API 接入。';
      } else {
        const display = session?.user?.displayName || session?.user?.username || '当前账号';
        bannerText.textContent = `当前由账号「${display}」托管模型配置：连接地址与密钥已隐藏，下方模型库、生成参数与联网设置仅作只读预览；切换到「API 接入」可随时使用本地配置。`;
      }
    }
  }

  form.elements.endpointUrl.disabled = accountManaged;
  form.elements.apiKey.disabled = accountManaged;
  if (form.elements.endpointUrl.dataset.localPlaceholder === undefined) {
    form.elements.endpointUrl.dataset.localPlaceholder = form.elements.endpointUrl.placeholder || '';
  }
  form.elements.endpointUrl.placeholder = accountManaged ? '由账户服务自动托管（已隐藏）' : form.elements.endpointUrl.dataset.localPlaceholder;
  if (form.elements.apiKey.dataset.localPlaceholder === undefined) {
    form.elements.apiKey.dataset.localPlaceholder = form.elements.apiKey.placeholder || '';
  }
  form.elements.apiKey.placeholder = accountManaged ? '由账户服务自动托管（已隐藏）' : form.elements.apiKey.dataset.localPlaceholder;
  if (accountManaged) {
    form.elements.endpointUrl.value = '';
    form.elements.apiKey.value = '';
    form.elements.apiKey.type = 'password';
  }

  const toggleKeyButton = document.querySelector<HTMLButtonElement>('#toggle-key')!;
  if (toggleKeyButton) {
    toggleKeyButton.disabled = accountManaged;
    if (accountManaged) toggleKeyButton.setAttribute('aria-pressed', 'false');
  }

  loadModelsButton.disabled = accountManaged;
  modelKind.disabled = accountManaged;
  form.elements.contextLength.disabled = accountManaged;
  form.elements.maxTokens.disabled = accountManaged;
  form.elements.temperature.disabled = accountManaged;
  reasoningEnabled.disabled = accountManaged;
  visionEnabled.disabled = accountManaged;
  webResearchEnabled.disabled = accountManaged;
  webSearchEndpoint.disabled = accountManaged;
  webFetchEndpoint.disabled = accountManaged;
  detectResearchButton.disabled = accountManaged;
  if (accountManaged) saveButton.disabled = true;

  applyModelKindVisibility();
  renderLibrary();
  renderDiscoveredModels();
  renderSaveState();
}

async function refreshOptionsForAccountState(session: AccountSession | null = null, { force = false } = {}) {
  if (disposed || syncingAccountOptions) return;
  const nextSession = session || await getAccountSession();
  if (disposed) return;
  if (!force && !accountManaged && nextSession?.mode !== 'account' && (configBusy || settingsDirty)) {
    return;
  }
  syncingAccountOptions = true;
  try {
    applyAccountManagedState(nextSession);
    await loadProviderConfigIntoForm();
    if (disposed) return;
    applyAccountManagedState(nextSession);
    await renderStorage();
    renderSaveState();
  } finally {
    syncingAccountOptions = false;
  }
}

syncAccountOptionsState = async () => {
  await refreshOptionsForAccountState(null, { force: false });
};

accountSettings = installAccountSettings({
  root: document.querySelector<HTMLElement>('#account-section'),
  onStateChange(session) {
    applyAccountManagedState(session);
    if (settingsReady) {
      void refreshOptionsForAccountState(session, { force: true });
    }
  },
});

try {
  const initialSession = await accountSettings.refresh();
  applyAccountManagedState(initialSession);
  await renderStorage();
  await loadProviderConfigIntoForm();
  applyAccountManagedState(initialSession);
  await renderStorage();
  await agentSettings.render();
  void localUserDataSync.sync().then(result => {
    if (result.readFailed || result.invalidKeys?.length || result.recoveryPending) {
      setStorageFeedback('本机用户数据部分或全部无法读取。已保留浏览器记录，请检查 user-data.json。', 'error');
    }
  }).catch(() => setStorageFeedback('同步本机用户数据失败，请检查文件夹权限。', 'error'));
  try {
    const hash = window.location.hash;
    if (hash === '#account-section' || hash === '#connection-section') {
      navigation.show(hash.slice(1));
    }
  } catch {}
} catch (error) {
  setStatus(`无法读取已有设置：${(error as Error).message}`, 'error');
} finally {
  settingsReady = true;
  renderSaveState();
}
