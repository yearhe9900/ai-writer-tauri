import { Channel, invoke } from '@tauri-apps/api/core';

export interface BackendErrorPayload {
  code: string;
  params?: Record<string, string>;
}

/**
 * 从 Tauri invoke reject 值中提取稳定错误码与可选 detail 参数。
 */
export function extractBackendError(err: unknown): { code: string; detail?: string } {
  if (err && typeof err === 'object' && 'code' in err) {
    const payload = err as BackendErrorPayload;
    return {
      code: typeof payload.code === 'string' ? payload.code : 'INTERNAL_ERROR',
      detail: payload.params?.detail,
    };
  }
  if (typeof err === 'string') {
    return { code: err };
  }
  if (err instanceof Error) {
    return { code: 'INTERNAL_ERROR', detail: err.message };
  }
  return { code: 'INTERNAL_ERROR' };
}

export interface NativeAppInfo {
  name: string;
  version: string;
  platform: string;
  arch: string;
  dataDir: string;
}

export interface NativeLockStatus {
  enabled: boolean;
  hasPasscode: boolean;
  hint: string;
}

/**
 * 判断当前是否运行在 Tauri 2 桌面容器内。
 * 纯浏览器预览模式自动回退 Mock，桌面端逐模块切换到真实 Rust 命令。
 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export const backendClient = {
  async getAppInfo(): Promise<NativeAppInfo | null> {
    if (!isTauriRuntime()) return null;
    return invoke<NativeAppInfo>('app_info');
  },

  async getLockStatus(): Promise<NativeLockStatus | null> {
    if (!isTauriRuntime()) return null;
    return invoke<NativeLockStatus>('lock_get_status');
  },

  async verifyLock(passcode: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('lock_verify', { passcode });
  },

  async updateLock(input: {
    enabled: boolean;
    currentPasscode?: string;
    newPasscode?: string;
    hint?: string;
  }): Promise<NativeLockStatus | null> {
    if (!isTauriRuntime()) return null;
    return invoke<NativeLockStatus>('lock_update', { input });
  },

  async setSecret(key: string, value: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('secret_set', { key, value });
  },

  async hasSecret(key: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('secret_has', { key });
  },

  async deleteSecret(key: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('secret_delete', { key });
  },

  // M1: SQLite 书房存储与会话租约
  async listBooksSummary(): Promise<Array<{
    id: string;
    title: string;
    subtitle: string;
    coverTone: string;
    updatedAt: string;
    chapterCount: number;
    finalizedCount: number;
  }> | null> {
    if (!isTauriRuntime()) return null;
    return invoke('library_list_books');
  },

  async getBook<T = unknown>(bookId: string): Promise<T | null> {
    if (!isTauriRuntime()) return null;
    return invoke<T>('library_get_book', { bookId });
  },

  async saveBook(book: unknown): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string>('library_save_book', { book });
  },

  async deleteBook(bookId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('library_delete_book', { bookId });
  },

  async acquireLease(bookId: string, ownerWindow = 'main'): Promise<{
    bookId: string;
    leaseId: string;
    ownerWindow: string;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('library_acquire_lease', { bookId, ownerWindow });
  },

  async releaseLease(bookId: string, leaseId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('library_release_lease', { bookId, leaseId });
  },

  async applyBlueprintCas(
    bookId: string,
    patches: Array<{ chapterNumber: number; baseHash: string; patchJson: Record<string, unknown> }>,
  ): Promise<{
    appliedChapters: number[];
    staleChapters: number[];
    skippedFinalized: number[];
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('library_apply_blueprint_cas', { bookId, patches });
  },

  async saveUnsavedCopy(
    bookId: string,
    record: {
      version?: number;
      chapterNumber: number;
      content: string;
      baseContent?: string;
      openAnnotations?: unknown[];
      savedAt: string;
    },
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('library_save_unsaved_copy', { bookId, record });
  },

  async clearUnsavedCopy(bookId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('library_clear_unsaved_copy', { bookId });
  },

  // M2: LLM 多协议适配器与流式任务编排
  async testLlmConnection(
    model: {
      id: string;
      name: string;
      protocol: string;
      baseUrl: string;
      modelName: string;
      contextWindow: number;
      isLocal: boolean;
    },
    proxy: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number },
  ): Promise<{ ok: boolean; latencyMs: number; message: string } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('llm_test_connection', { model, proxy });
  },

  async discoverLocalClis(): Promise<
    Array<{
      id: string;
      name: string;
      preset: string;
      binaryPath: string;
      version: string;
      defaultModel: string;
      supportsModelList: boolean;
    }>
  > {
    if (!isTauriRuntime()) return [];
    return invoke('llm_discover_clis');
  },

  async fetchLlmModels(
    model: {
      id: string;
      name: string;
      protocol: string;
      baseUrl: string;
      modelName: string;
      contextWindow: number;
      isLocal: boolean;
    },
    proxy: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number },
  ): Promise<string[] | null> {
    if (!isTauriRuntime()) return null;
    return invoke('llm_fetch_models', { model, proxy });
  },

  async probeContextWindow(
    model: {
      id: string;
      name: string;
      protocol: string;
      baseUrl: string;
      modelName: string;
      contextWindow: number;
      isLocal: boolean;
    },
    proxy: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number },
  ): Promise<{ contextWindow: number; source: 'measured' | 'provider' } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('llm_probe_context_window', { model, proxy });
  },

  async startLlmStreamRun(params: {
    bookId: string;
    chapterNumber?: number;
    title: string;
    model: {
      id: string;
      name: string;
      protocol: string;
      baseUrl: string;
      modelName: string;
      contextWindow: number;
      isLocal: boolean;
    };
    proxy: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number };
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    onEvent: (event: {
      kind: 'started' | 'delta' | 'completed' | 'cancelled' | 'failed';
      run_id: string;
      delta?: string;
      accumulated_len?: number;
      timestamp?: string;
      text?: string;
      recovery_candidate?: string;
      error_code?: string;
    }) => void;
  }): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const channel = new Channel<Parameters<typeof params.onEvent>[0]>();
    channel.onmessage = params.onEvent;
    return invoke<string>('llm_stream_run', {
      bookId: params.bookId,
      chapterNumber: params.chapterNumber ?? null,
      title: params.title,
      model: params.model,
      proxy: params.proxy,
      messages: params.messages,
      onEvent: channel,
    });
  },

  async cancelRun(runId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('workflow_cancel_run', { runId });
  },

  async discardRecovery(runId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('workflow_discard_recovery', { runId });
  },

  // M3: 分道知识库检索、同名冲突检测与上下文组装
  async searchKnowledgeLanes(
    bookId: string,
    query: string,
    currentChapter: number,
    includeFinalizedLane = true,
  ): Promise<{
    authorMaterial: Array<{ docId: string; docTitle: string; snippet: string; score: number }>;
    finalizedChapter: Array<{
      docId: string;
      docTitle: string;
      sourceChapter?: number;
      snippet: string;
      score: number;
    }>;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('kb_search_lanes', {
      bookId,
      query,
      currentChapter,
      includeFinalizedLane,
    });
  },

  async checkKnowledgeConflict(
    bookId: string,
    title: string,
    content: string,
    materialRole = 'author-material',
  ): Promise<
    | { kind: 'none' }
    | { kind: 'identical'; existingId: string }
    | { kind: 'conflict'; existingId: string; title: string }
    | null
  > {
    if (!isTauriRuntime()) return null;
    return invoke('kb_check_conflict', { bookId, title, content, materialRole });
  },

  async assembleChapterContext(
    bookId: string,
    chapterNumber: number,
    authorNote = '',
    activeSkills: string[] = [],
    options?: {
      customGuidance?: string;
      roleTone?: string;
      creativeStrategy?: string;
      embeddingModel?: {
        id: string;
        name: string;
        protocol: string;
        baseUrl: string;
        modelName: string;
        contextWindow: number;
        isLocal: boolean;
      } | null;
      rerankModel?: {
        id: string;
        name: string;
        protocol: string;
        baseUrl: string;
        modelName: string;
        contextWindow: number;
        isLocal: boolean;
      } | null;
      proxy?: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number };
    },
  ): Promise<{
    writingLanguage: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    diagnostics: Array<{ label: string; detail: string; tokensEstimate: number; lane: string }>;
    knowledgeUseSummary: string;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('context_assemble_chapter', {
      bookId,
      chapterNumber,
      authorNote,
      activeSkills,
      customGuidance: options?.customGuidance,
      roleTone: options?.roleTone,
      creativeStrategy: options?.creativeStrategy,
      embeddingModel: options?.embeddingModel ?? null,
      rerankModel: options?.rerankModel ?? null,
      proxy: options?.proxy ?? null,
    });
  },

  // M4: 段落补丁、漂移筛选、五分位文风采样、专名检测与双语提示词构造
  async applyParagraphPatch(params: {
    originalText: string;
    edits: Array<{ op: 'replace' | 'insert_after' | 'delete'; p: number; text?: string; for?: string[] }>;
    skipped: Array<{ id: string; reason: string }>;
    protectedIssueIds: string[];
  }): Promise<{
    blocks: Array<{ kind: string; paragraphIndex: number; original: string; revised: string; forIds: string[] }>;
    skipped: Array<{ id: string; reason: string }>;
    mergedText: string;
    appliedEditCount: number;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('patch_apply_paragraph', params);
  },

  async filterReviewDrift(
    issues: Array<{ id: string; quote?: string }>,
    currentContent: string,
  ): Promise<{ survivingIds: string[]; droppedIds: string[] } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('patch_filter_review_drift', { issues, currentContent });
  },

  async selectStyleSamples(
    chapters: Array<{ title: string; content: string }>,
    minChars = 200,
  ): Promise<{
    selected: Array<{ title: string; content: string }>;
    skippedShortCount: number;
    skippedMetaCount: number;
    fallbackUsed: boolean;
    estimatedTokens: number;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('style_select_samples', { chapters, minChars });
  },

  async detectStyleLeaks(styleSummary: string, forbiddenTerms: string[]): Promise<string[] | null> {
    if (!isTauriRuntime()) return null;
    return invoke('style_detect_leaks', { styleSummary, forbiddenTerms });
  },

  async checkDeathState(value: string): Promise<boolean | null> {
    if (!isTauriRuntime()) return null;
    return invoke('character_check_death_state', { value });
  },

  async buildWorkflowPrompt(input: {
    workflow: 'review' | 'patch-revision' | 'recheck' | 'blueprint-check' | 'selection' | 'style-extract';
    writingLanguage: 'zh' | 'en';
    content: string;
    extra?: string;
    beatSheet?: string;
    mustAppear?: string[];
    bookContext?: string;
    customGuidance?: string;
    roleTone?: string;
    activeSkills?: string[];
  }): Promise<{
    writingLanguage: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('prompt_build_workflow', { input });
  },

  // M5: 导出、.ainovel 便携归档、WebDAV 文件级备份与 Skill 安全扫描
  async exportBookFormatted(
    bookId: string,
    format: 'md' | 'txt',
    onlyFinalized = false,
  ): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string>('export_book_formatted', { bookId, format, onlyFinalized });
  },

  async exportBookEpubBytes(
    bookId: string,
    onlyFinalized: boolean,
  ): Promise<{ fileName: string; bytes: number[] } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('export_book_epub_bytes', { bookId, onlyFinalized });
  },

  async exportBookSplitZipBytes(
    bookId: string,
    onlyFinalized: boolean,
  ): Promise<{ fileName: string; bytes: number[] } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('export_book_split_zip_bytes', { bookId, onlyFinalized });
  },

  async listLlmUsage(
    bookId?: string,
    limit = 60,
  ): Promise<{
    totalCalls: number;
    successCalls: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCachedTokens: number;
    reportedUsageCalls: number;
    reportedCacheCalls: number;
    avgTtftMs: number | null;
    records: Array<{
      id: string;
      bookId: string;
      chapterNumber?: number;
      stage: string;
      modelName: string;
      protocol: string;
      inputTokens?: number | null;
      outputTokens?: number | null;
      totalTokens?: number | null;
      cachedInputTokens?: number | null;
      ttftMs?: number | null;
      durationMs: number;
      status: string;
      createdAt: string;
    }>;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('llm_list_usage', { bookId: bookId ?? null, limit });
  },

  async searchKnowledgeHybrid(params: {
    bookId: string;
    query: string;
    currentChapter: number;
    includeFinalizedLane: boolean;
    embeddingModel?: {
      id: string;
      name: string;
      protocol: string;
      baseUrl: string;
      modelName: string;
      contextWindow: number;
      isLocal: boolean;
    } | null;
    rerankModel?: {
      id: string;
      name: string;
      protocol: string;
      baseUrl: string;
      modelName: string;
      contextWindow: number;
      isLocal: boolean;
    } | null;
    proxy: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number };
  }): Promise<{
    authorMaterial: Array<{
      docId: string;
      docTitle: string;
      materialRole: string;
      sourceChapter?: number;
      snippet: string;
      score: number;
    }>;
    finalizedChapter: Array<{
      docId: string;
      docTitle: string;
      materialRole: string;
      sourceChapter?: number;
      snippet: string;
      score: number;
    }>;
    retrievalMode?: string;
    cachedChunks?: number;
    newlyEmbeddedChunks?: number;
    totalCandidateChunks?: number;
    rerankApplied?: boolean;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('kb_search_hybrid', {
      bookId: params.bookId,
      query: params.query,
      currentChapter: params.currentChapter,
      includeFinalizedLane: params.includeFinalizedLane,
      embeddingModel: params.embeddingModel ?? null,
      rerankModel: params.rerankModel ?? null,
      proxy: params.proxy,
    });
  },

  async getKnowledgeEmbeddingStatus(
    bookId: string,
    embeddingModel: {
      id: string;
      name: string;
      protocol: string;
      baseUrl: string;
      modelName: string;
      contextWindow: number;
      isLocal: boolean;
    },
  ): Promise<{
    totalChunks: number;
    indexedChunks: number;
    newlyEmbedded: number;
    modelName: string;
    ready: boolean;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('kb_embedding_status', { bookId, embeddingModel });
  },

  async syncKnowledgeEmbeddings(
    bookId: string,
    embeddingModel: {
      id: string;
      name: string;
      protocol: string;
      baseUrl: string;
      modelName: string;
      contextWindow: number;
      isLocal: boolean;
    },
    proxy: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number },
  ): Promise<{
    totalChunks: number;
    indexedChunks: number;
    newlyEmbedded: number;
    modelName: string;
    ready: boolean;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('kb_sync_embeddings', { bookId, embeddingModel, proxy });
  },

  async exportPortableArchive(bookId: string, destPath: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string>('backup_export_archive', { bookId, destPath });
  },

  async restorePortableArchive(srcPath: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string>('backup_restore_archive', { srcPath });
  },

  async exportArchiveBytes(bookId: string): Promise<{ fileName: string; bytes: number[] } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('backup_export_archive_bytes', { bookId });
  },

  async restoreArchiveBytes<T = unknown>(bytes: number[]): Promise<T | null> {
    if (!isTauriRuntime()) return null;
    return invoke('backup_restore_archive_bytes', { bytes });
  },

  async parseImportedDocumentBytes(
    fileName: string,
    bytes: number[],
  ): Promise<{
    title: string;
    format: string;
    rawText: string;
    chapters: Array<{ title: string; content: string }>;
  } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('import_parse_document_bytes', { fileName, bytes });
  },

  async testWebDav(
    config: { url: string; username: string; remoteDir: string },
    proxy: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number },
  ): Promise<{ ok: boolean; status: number; message: string } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('webdav_test_connection', { config, proxy });
  },

  async uploadBookToWebDav(
    bookId: string,
    config: { url: string; username: string; remoteDir: string },
    proxy: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number },
  ): Promise<{ ok: boolean; status: number; message: string } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('webdav_upload_book_archive', { bookId, config, proxy });
  },

  async scanSkillMarkdown(
    content: string,
  ): Promise<{ safe: boolean; blockedReasons: string[] } | null> {
    if (!isTauriRuntime()) return null;
    return invoke('skill_scan_markdown', { content });
  },
};
