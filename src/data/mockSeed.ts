import { AppSettings, BookProject, GenerationRun } from '../types/novel';

export const INITIAL_SETTINGS: AppSettings = {
  theme: 'light',
  locale: 'zh-CN',
  fontSize: 16,
  notifyWhenBackground: true,
  blueprintStateCheckAfterFinalize: true,
  creativeStrategy: 'suspense-tight',
  reasoningEffort: 'auto',
  appLock: {
    enabled: false,
    passcode: '',
    hint: '',
  },
  webdav: {
    enabled: false,
    url: '',
    username: '',
    passwordMasked: '',
    remoteDir: '/inkwell-backups',
  },
  defaultModelId: '',
  routing: {},
  proxy: {
    enabled: false,
    type: 'http',
    host: '127.0.0.1',
    port: 7890,
  },
  models: [],
  skills: [],
  promptTemplates: {},
};

export const INITIAL_BOOKS: BookProject[] = [];

export const INITIAL_RUNS: GenerationRun[] = [];
