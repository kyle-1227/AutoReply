import { emptyTask, newReview, demoReviews, demoReply, STEP_MS, MANUAL_REASON, isActive, isFinished, hasUnresolved, canUndoSkip } from "../../../core/tasks/model.js";
import { createQueue } from "../../../shared/utils/queue.js";
import { reviewContent, reviewIdentity, validateReview, validateReviewBatch, readFailureRecord } from "../review-context.js";
import { nextQueueOrder, pendingReviews, restoreQueueOrder } from "./review-queue.js";

function setReviewInput(review, input) {
  review.text = input.text;
  review.platformReview = structuredClone(input);
  review.attachments = input.attachments.map((attachment, index) => ({ ...attachment, id: `${review.id}:${index}` }));
}
const sameShop = (source, expected) => Boolean(source && expected) && source.platform === expected.platform &&
  source.market === expected.market && source.shopId === expected.shopId;
const publishUncertain = "提交结果暂未确认，将在打开评价页侧栏时自动核对。";

function unavailableReason(input) {
  if (!input) return "not_found";
  if (input.platformReply.count > 0) return "already_replied";
  return input.platformReply.canReply ? null : "not_allowed";
}

/**
 * One owner for a task queue. Storage, generation and browser reads are injected so
 * cancellation/recovery behavior can be checked without launching a browser.
 */
export class TaskRunner {
  constructor({ load, save, onChange = () => {}, wakeup = async () => {}, now = Date.now,
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = timer => clearTimeout(timer), stepMs = STEP_MS, canProcess = async () => true,
    readReviews, generateReply, publishReply, decision = () => null, canRead = async () => true, controlRun = async () => {} }) {
    Object.assign(this, { load, save, onChange, wakeup, now, setTimer, clearTimer, stepMs, canProcess, readReviews, generateReply, publishReply, decision, canRead, controlRun });
    this.state = emptyTask();
    this.enqueue = createQueue();
    this.timer = null;
    this.work = null;
    this.controlAbort = null;
    this.lastControl = "";
  }

  snapshot() {
    return structuredClone(this.state);
  }

  get generation() { return this.state.generation; }

  cancelTick() {
    this.state.generation += 1;
    this.clearTimer(this.timer);
    this.timer = null;
    this.controlAbort?.abort();
    if (this.work?.manual) {
      const item = this.state.reviews.find(r => r.id === this.work.id);
      if (item?.publishState === "dispatching") this.awaitVerification(item);
    }
    this.work?.controller.abort(new DOMException("当前处理已停止。", "AbortError"));
    this.work = null;
    this.state.reading = false;
    this.state.callState = null;
  }

  resetCurrent() {
    const current = this.state.reviews.find(review => review.id === this.state.currentId);
    if (current?.status === "processing") {
      if (this.state.mode === "llm") this.state.queueCursor = { reviewId: current.id };
      if (current.publishState === "dispatching") {
        this.awaitVerification(current);
      } else {
        current.status = current.confirmation ? "approved" : "pending";
        if (!current.confirmation && current.publishState !== "ready") current.reply = "";
      }
    }
    this.state.currentId = null;
    this.state.phase = 0;
    this.state.nextStepAt = null;
  }

  async restore({ newBrowserSession = false } = {}) {
    const saved = await this.load();
    if (saved?.version === 1 && Array.isArray(saved.reviews)) this.state = { ...emptyTask(), ...saved, reading: false, callState: null };
    restoreQueueOrder(this.state);
    this.state.generation = (this.state.generation || 0) + 1;
    for (const review of this.state.reviews) {
      if (review.publishState === "dispatching") this.awaitVerification(review);
    }
    if (this.state.status === "ended") this.resetCurrent();
    // A close can occur after confirmation is durable but before the completed task claims the page.
    if (this.state.status === "completed" && this.state.reviews.some(r => r.status === "approved")) {
      this.state.status = "paused";
      this.state.error = "人工定稿已保存，点击继续后发布。";
    }
    if (isActive(this.state) && (newBrowserSession || this.state.mode === "llm")) {
      this.resetCurrent();
      this.state.status = "paused";
      if (this.state.mode === "llm") this.state.error = "店铺任务已恢复为暂停，请确认来源页和待人工事项后继续。";
    }
    if (this.state.status === "running") this.claimNext();
    if (this.state.mode === "llm" && this.state.reviewSource && !this.state.publishOnly) {
      const key = this.lastControl = `${this.generation}:${this.state.status}`;
      void this.controlRun({ source: this.state.reviewSource, generation: this.generation, status: this.state.status }).catch(() => {
        if (this.lastControl === key) this.lastControl = "";
      });
    }
    await this.commit();
    return this.snapshot();
  }

  claimNext() {
    if (this.state.status !== "running" || this.state.currentId) return;
    const next = pendingReviews(this.state)[0];
    if (!next) {
      this.state.queueCursor = null;
      if (this.state.mode === "llm" && this.state.reviewSource && !this.state.publishOnly) {
        this.state.nextStepAt = this.now();
        return; // Re-read once at the end to include newly arrived, unseen reviews.
      }
      this.state.status = "completed";
      this.state.nextStepAt = null;
      return;
    }
    this.state.publishOnly = next.status === "approved" && !this.state.reviews.some(r => r.status === "pending");
    next.status = "processing";
    if (this.state.mode === "llm") this.state.queueCursor = { reviewId: next.id };
    this.state.currentId = next.id;
    this.state.phase = 0;
    this.state.nextStepAt = this.now() + (this.state.mode === "llm" ? 0 : this.stepMs);
  }

  async syncRun() {
    if (this.state.mode !== "llm" || !this.state.reviewSource || (this.state.publishOnly && this.state.status === "running")) return;
    if (!["running", "recovering", "paused", "ended", "completed"].includes(this.state.status)) return;
    const key = `${this.generation}:${this.state.status}`;
    if (key === this.lastControl) return;
    const controller = new AbortController();
    this.controlAbort = controller;
    try {
      const result = await this.controlRun({ source: this.state.reviewSource, generation: this.generation, status: this.state.status }, controller.signal);
      if (result?.expiresAt && !hasUnresolved(this.state)) this.state.expiresAt = result.expiresAt;
      controller.signal.throwIfAborted();
      this.lastControl = key;
    } finally { if (this.controlAbort === controller) this.controlAbort = null; }
  }

  async commit() {
    if (isFinished(this.state)) this.state.queueCursor = null;
    if (hasUnresolved(this.state)) delete this.state.expiresAt;
    this.state.revision += 1;
    try {
      try { await this.syncRun(); }
      catch (error) {
        if (isActive(this.state)) throw error;
        this.state.error ||= "本机处理已停止，组件连接恢复后可继续。";
      }
      await this.save(this.snapshot());
      await this.wakeup(this.state.status === "running");
    } catch (error) {
      this.cancelTick();
      this.resetCurrent();
      this.state.status = "paused";
      this.state.error = error.name === "AbortError" ? "已停止当前操作。" : error.message;
      // Local cancellation stays immediate even when the backend is unavailable.
      void this.syncRun().catch(() => {});
      await this.save(this.snapshot()).catch(() => {});
      this.onChange();
      throw error;
    }
    this.onChange();
    this.schedule();
  }

  schedule() {
    this.clearTimer(this.timer);
    this.timer = null;
    if (this.state.status !== "running" || this.work) return;
    const expected = this.generation;
    const delay = Math.max(0, this.state.nextStepAt - this.now());
    this.timer = this.setTimer(() => {
      this.tick(expected).catch(() => {}); // commit publishes any storage error.
    }, delay);
  }

  tick(expected = this.generation) {
    return this.enqueue(async () => {
      if (expected !== this.generation || this.state.status !== "running") return;
      if (!await this.canProcess()) return;
      if (expected !== this.generation || this.state.status !== "running") return;
      if (this.state.mode === "llm") {
        this.launchGeneration(expected);
        return;
      }
      this.claimNext();
      if (this.state.status !== "running") return this.commit();
      if (this.now() < this.state.nextStepAt) return this.schedule();
      const current = this.state.reviews.find(review => review.id === this.state.currentId);
      if (this.state.phase < 2) {
        this.state.phase += 1;
        if (this.state.phase === 2) current.reply = demoReply(current);
        this.state.nextStepAt = this.now() + this.stepMs;
      } else {
        current.status = "replied";
        current.completedAt = this.now();
        this.state.currentId = null;
        this.state.phase = 0;
        this.state.nextStepAt = null;
        this.claimNext();
      }
      await this.commit();
    });
  }

  awaitVerification(review) {
    // Preserve the surrounding IDs before a later list refresh moves items.
    const ordered = this.state.reviews.filter(r => r.platformReview)
      .sort((a, b) => (a.listPosition?.index ?? Infinity) - (b.listPosition?.index ?? Infinity));
    const index = ordered.indexOf(review);
    if (index >= 0) review.verificationIds = ordered.slice(Math.max(0, index - 3), index + 4).map(r => r.id);
    review.status = "skipped";
    review.publishState = "checking";
    review.skip = { reason: "checking", stage: "before_publish", at: this.now() };
    this.state.checkpointId = review.id;
  }

  skipReview(review, reason) {
    if (review.status === "skipped" && review.skip?.reason === reason) return;
    const stage = review.reply ? "before_publish" : "before_generation";
    const at = this.now();
    Object.assign(review, { status: "skipped", publishState: "skipped", skip: { reason, stage, at },
      manualReason: "", reply: "", generationRecord: null, retryAt: null, completedAt: at });
    delete review.failureRecord;
    delete review.verificationIds;
    delete review.handling;
    delete review.confirmation;
    delete this.state.expiresAt;
  }

  mergeBatch(batch) {
    validateReviewBatch(batch);
    if (this.state.reviewSource && !sameShop(this.state.reviewSource, batch.source)) {
      throw new Error("当前任务的店铺发生变化，请结束任务并清空后重新读取。");
    }
    if (this.state.mode !== "llm" && this.state.reviews.length) throw new Error("请先清空演示记录，再读取店铺评价。");
    this.state.mode = "llm";
    this.state.reviewSource = structuredClone(batch.source);
    this.state.pagination = { ...batch.pagination, readCount: batch.reviews.length };
    const previous = new Map(this.state.reviews.filter(review => review.platformReview)
      .map(review => [reviewIdentity(review.source, review.platformReview), review]));
    const present = new Set(batch.reviews.map(review => reviewIdentity(batch.source, review)));
    const cursor = this.state.reviews.find(item => item.id === this.state.queueCursor?.reviewId);
    // Overlapping or changing pages are not evidence that an absent review was removed.
    const complete = batch.pagination.complete !== false;
    const lostCursor = complete && cursor?.platformReview && !present.has(reviewIdentity(cursor.source, cursor.platformReview));
    const remaining = lostCursor ? pendingReviews(this.state) : [];
    for (const [key, review] of previous) {
      if (complete && !present.has(key) && ["pending", "failed"].includes(review.status)) {
        this.skipReview(review, "not_found");
      }
    }
    restoreQueueOrder(this.state);
    let order = nextQueueOrder(this.state);
    const pageSize = batch.pagination.pageSize;
    for (const [index, input] of batch.reviews.entries()) {
      const identity = reviewIdentity(batch.source, input);
      let review = previous.get(identity);
      const listPosition = { index, page: batch.reviewPages?.[index] ?? Math.floor(index / pageSize) + 1, pageSize };
      if (!review) {
        review = { id: crypto.randomUUID(), text: input.text, status: "pending", queueOrder: order++, manualReason: "",
          reply: "", createdAt: this.now(), completedAt: null, source: { ...batch.source } };
        this.state.reviews.push(review);
        previous.set(identity, review);
      }
      review.listPosition = listPosition;
      if (review.confirmation || ["manual", "skipped", "replied"].includes(review.status) || (this.publishReply && review.status === "generated")) continue;
      const decision = this.decision(batch.source, input.reviewId);
      const reason = decision === "replied" ? "already_replied" : decision === "uncertain" ? "unknown"
        : decision?.startsWith("skip:") ? decision.slice(5) : unavailableReason(input);
      if (reason) {
        if (["pending", "failed"].includes(review.status)) {
          setReviewInput(review, input);
          this.skipReview(review, reason);
        }
        continue;
      }
      if (review.platformReview && reviewContent(review.platformReview) !== reviewContent(input)) {
        if (review.status !== "pending") review.queueOrder = order++;
        Object.assign(review, { status: review.status === "failed" ? "failed" : "pending",
          reply: "", generationRecord: null, completedAt: null, retryAt: null });
        delete review.publishState;
      }
      // Refresh signed media URLs even when the review itself has not changed.
      setReviewInput(review, input);
    }
    if (lostCursor) {
      // The saved index can now point at a new arrival or a different page.
      const next = remaining.find(item => item.status === "pending");
      this.state.queueCursor = next ? { reviewId: next.id } : null;
    }
  }

  async read() {
    if (this.work || isActive(this.state)) throw new Error("请先暂停当前处理，再重新读取评价。");
    if (!this.readReviews) throw new Error("当前来源页无法读取评价。");
    const work = { generation: this.generation, controller: new AbortController() };
    this.work = work;
    this.state.reading = true;
    this.state.error = "";
    const current = () => this.work === work && this.generation === work.generation;
    try {
      await this.enqueue(() => this.commit());
      if (!current()) throw new DOMException("评价读取已停止。", "AbortError");
      if (!await this.canRead()) throw new Error("当前来源页无法读取评价。");
      if (!current()) throw new DOMException("评价读取已停止。", "AbortError");
      const batch = await this.readReviews({ signal: work.controller.signal });
      await this.enqueue(async () => {
        if (!current() || !await this.canRead() || !current()) throw new DOMException("来源页已改变。", "AbortError");
        this.mergeBatch(batch);
        this.state.reading = false;
        this.state.endReason = "";
        if (isFinished(this.state)) this.state.status = "idle";
        await this.commit();
      });
      return this.snapshot();
    } catch (error) {
      if (current()) await this.enqueue(async () => {
        if (!current()) return;
        this.state.reading = false;
        this.state.error = error.message;
        await this.commit();
      });
      throw error;
    } finally { if (this.work === work) this.work = null; }
  }

  launchGeneration(expected) {
    if (this.work) return;
    const work = { generation: expected, controller: new AbortController() };
    this.work = work;
    work.done = this.runGeneration(work).catch(() => {}); // commit publishes storage failures.
  }

  advanceAfterReview() {
    this.work = null;
    this.state.callState = null;
    this.resetCurrent();
    this.claimNext();
    return this.commit();
  }

  reconcileRemaining(batch) {
    this.mergeBatch(batch);
    if (!pendingReviews(this.state).length) this.state.status = "completed";
  }

  // Positions are from the last full read. Nearby IDs remain useful even when
  // published rows have disappeared and the saved page is several pages off.
  lookupPosition(review) {
    const position = review.listPosition;
    if (!Number.isInteger(position?.index) || !Number.isInteger(position.pageSize)) return position;
    const before = [], after = [];
    for (const item of this.state.reviews) {
      const distance = item.listPosition?.index - position.index;
      if (!distance || Math.abs(distance) > position.pageSize || !item.platformReview || !sameShop(item.source, review.source)) continue;
      (distance < 0 ? before : after).push(item.platformReview.reviewId);
    }
    return { ...position, before, after };
  }

  async refreshCurrentReview(review, work, current) {
    const source = this.state.reviewSource;
    const reviewId = review.platformReview.reviewId;
    work.position = this.lookupPosition(review);
    const batch = await this.readReviews({ signal: work.controller.signal, includeReview: true,
      lookup: { shopId: source.shopId, reviewId, position: work.position } });
    return this.enqueue(async () => {
      if (!current() || !await this.canProcess() || !current()) return false;
      if (!sameShop(batch.source, source) || !sameShop(review.source, source)) {
        throw Object.assign(new Error("评价来源店铺已改变，请核对原任务页。"), { code: "PAGE_READ_FAILED" });
      }
      const input = batch.reviews.find(item => item.reviewId === reviewId);
      if (input) validateReview(input);
      const reason = unavailableReason(input);
      if (reason) {
        if (batch.scannedList && !this.state.publishOnly) this.reconcileRemaining(batch.scannedList);
        if (input) setReviewInput(review, input);
        this.skipReview(review, reason);
        await this.advanceAfterReview();
        return false;
      }
      if (reviewContent(review.platformReview) !== reviewContent(input)) {
        if (review.confirmation) {
          this.skipReview(review, "changed");
          await this.advanceAfterReview();
          return false;
        }
        review.reply = "";
        review.generationRecord = null;
        review.retryAt = null;
        delete review.publishState;
      }
      setReviewInput(review, input);
      return true;
    });
  }

  async runPublication(review, work, current) {
    const failure = message => Object.assign(new Error(message), { code: "PUBLISH_FAILED" });
    const result = await this.publishReply(structuredClone(review), {
      signal: work.controller.signal,
      confirmed: review.confirmation,
      position: work.position,
      beforeSubmit: () => this.enqueue(async () => {
        if (!current() || !await this.canProcess() || !current()) throw new DOMException("已停止发布，来源页已改变。", "AbortError");
        review.publishState = "dispatching";
        if (!review.confirmation) review.replySource = "automatic";
        await this.commit();
      }),
    });
    await this.enqueue(async () => {
      if (!current() || !await this.canProcess() || !current()) return;
      if (result.state === "published" && review.publishState === "dispatching") {
        review.status = "replied";
        review.completedAt = this.now();
        delete review.publishState;
        delete review.confirmation;
        delete review.handling;
      } else if (result.state === "ineligible" || result.state === "missing") {
        if (result.scannedList && !this.state.publishOnly) this.reconcileRemaining(result.scannedList);
        if (result.platformReply) review.platformReview.platformReply = result.platformReply;
        this.skipReview(review, result.reason || (result.state === "missing" ? "not_found" : "not_allowed"));
      } else if (["changed", "duplicate", "rejected"].includes(result.state)) {
        this.skipReview(review, result.state);
      } else if (result.state === "blocked") {
        review.publishState = "ready";
        throw failure(result.message || "发布前校验失败，已暂停任务。");
      } else {
        throw failure(publishUncertain);
      }
      await this.advanceAfterReview();
    });
  }

  async runGeneration(work) {
    const current = () => this.work === work && work.generation === this.generation && this.state.status === "running";
    const review = this.state.reviews.find(item => item.id === this.state.currentId);
    try {
      if (!current()) return;
      if (!review) {
        const batch = await this.readReviews({ signal: work.controller.signal });
        await this.enqueue(async () => {
          if (!current() || !await this.canProcess() || !current()) return;
          this.resetCurrent();
          this.reconcileRemaining(batch);
          this.work = null;
          this.claimNext();
          await this.commit();
        });
        return;
      }
      if (review.platformReview && (!await this.refreshCurrentReview(review, work, current) || !current())) return;
      if (review.confirmation || (review.publishState === "ready" && this.publishReply)) {
        await this.runPublication(review, work, current);
        return;
      }
      if (review.retryAt > this.now()) throw Object.assign(new Error(`服务要求等待，请于 ${new Date(review.retryAt).toLocaleTimeString()} 后继续。`), { code: "RETRY_WAIT" });
      const generated = await this.generateReply(structuredClone(review), {
        source: this.state.reviewSource, generation: work.generation, signal: work.controller.signal,
        onStateChange: callState => {
          if (!current()) return;
          void this.enqueue(async () => {
            if (!current() || review.publishState) return;
            this.state.callState = callState;
            review.retryAt = callState.nextRetryAt;
            await this.commit();
          }).catch(() => {});
        },
      });
      await this.enqueue(async () => {
        if (!current() || !await this.canProcess() || !current()) return;
        if (generated.result.decision === "skip") {
          this.skipReview(review, "media_unavailable");
          await this.advanceAfterReview();
          return;
        }
        review.reply = generated.result.replyText;
        review.status = generated.result.decision === "reply" ? "generated" : "manual";
        review.manualReason = generated.result.reason;
        if (review.status === "manual") {
          review.manualSource = "model";
          review.manualCategory = generated.result.category || "general";
        }
        review.generationRecord = { ...generated.record, result: generated.result };
        delete review.failureRecord;
        review.completedAt = this.now();
        review.retryAt = null;
        if (this.publishReply && review.platformReview && review.status === "generated") {
          review.status = "processing";
          review.publishState = "ready";
          review.completedAt = null;
          this.state.callState = null;
          await this.commit();
          return;
        }
        await this.advanceAfterReview();
      });
      if (current() && review.publishState === "ready") await this.runPublication(review, work, current);
    } catch (error) {
      if (!current()) return;
      await this.enqueue(async () => {
        if (!current()) return;
        const failure = error.code === "VIDEO_FALLBACK_FAILED" && readFailureRecord(error.failureRecord);
        if (failure && review) {
          if (!await this.canProcess() || !current()) return;
          Object.assign(review, { status: "failed", failureRecord: failure, reply: "", completedAt: null, retryAt: null, generationRecord: null });
          await this.advanceAfterReview();
          return;
        }
        const dispatching = review?.publishState === "dispatching";
        const known = ["INPUT_INVALID", "OUTPUT_INVALID", "MODEL_REFUSED", "CONTEXT_INVALID", "MEDIA_UNAVAILABLE", "KEY_MISSING", "RETRY_WAIT", "PAGE_READ_FAILED", "GENERATION_FAILED", "COST_STORAGE_FAILED", "PUBLISH_FAILED"];
        this.cancelTick();
        this.resetCurrent();
        this.state.status = "paused";
        let message = "评价读取或模型调用失败，任务已暂停，请检查页面、网络和本机组件后继续。";
        if (dispatching) message = publishUncertain;
        else if (known.includes(error.code)) message = error.message;
        else if (review?.publishState === "ready") message = "准备发布时无法连接原评价页，任务已暂停，生成的回复已保留。";
        else if (error.status) message = `模型请求失败（HTTP ${error.status}），任务已暂停，请负责人检查模型账户后继续。`;
        this.state.error = message;
        await this.commit();
      });
    }
  }

  // Caller holds the runner queue. Publish the new row to UI only after storage accepts it.
  async saveManualRow(item, next, { withdrawing = false } = {}) {
    const snapshot = this.snapshot();
    snapshot.reviews[this.state.reviews.indexOf(item)] = next;
    snapshot.revision++;
    if (withdrawing) {
      snapshot.currentId = null;
      snapshot.queueCursor = null;
      snapshot.nextStepAt = null;
    }
    await this.save(snapshot);
    this.state.reviews[this.state.reviews.indexOf(item)] = next;
    this.state.revision = snapshot.revision;
    if (withdrawing) {
      this.work?.controller.abort();
      this.work = null;
      this.resetCurrent();
      this.state.queueCursor = null;
      this.claimNext();
      await this.commit();
    } else this.onChange();
  }

  async manualDecision(type, payload) {
    const item = this.getReview(payload.id), next = structuredClone(item);
    const { version, text, notes } = payload;
    const draft = item.handling;
    if (!Number.isSafeInteger(version) || version < 0) throw new Error("草稿版本无效。");
    if (type === "QUEUE_MANUAL" && item.confirmation?.version === version && item.confirmation.text === text) return this.snapshot();
    if (type === "WITHDRAW_MANUAL") {
      if (!item.confirmation || item.confirmation.version !== version || !["approved", "processing"].includes(item.status) ||
          item.publishState === "dispatching") throw new Error("这条定稿已变化或已开始提交，无法撤回。");
      next.status = "manual";
      next.handling.version++;
      next.reply = "";
      delete next.replySource;
      delete next.publishState;
      delete next.confirmation;
    } else {
      if (item.status !== "manual" || (draft?.version || 0) !== version) throw new Error("评价或草稿已变化，请重新打开。");
      if (type === "MANUAL_DRAFT") {
        if (typeof text !== "string" || text.length > 300 || typeof notes !== "string" || notes.length > 4000)
          throw new Error("回复或处理意见过长。");
        next.handling = { ...draft, text, notes, version: version + 1 };
      } else if (type === "RESOLVE_MANUAL") {
        if (!["external", "operator_no_reply"].includes(payload.reason)) throw new Error("处理方式无效。");
        this.skipReview(next, item.publishState === "uncertain" ? "unknown" : payload.reason);
      } else {
        if (!item.platformReview || !sameShop(item.source, this.state.reviewSource) || !draft ||
            typeof text !== "string" || !text.trim() || text.length > 300 || draft.text !== text ||
            ["uncertain", "checking", "dispatching"].includes(item.publishState) || this.decision(item.source, item.platformReview.reviewId))
          throw new Error("请核对最终回复和评价的发布状态。");
        next.status = "approved";
        next.publishState = "ready";
        next.confirmation = { id: item.id, version, text };
        next.replySource = !draft.aiText ? "manual" : draft.aiText === text ? "assisted" : "edited";
        next.reply = text;
        next.queueOrder = nextQueueOrder(this.state);
        next.completedAt = null;
      }
    }
    await this.saveManualRow(item, next, { withdrawing: type === "WITHDRAW_MANUAL" && this.state.currentId === item.id });
    return this.snapshot();
  }

  startProcessing() {
    this.cancelTick();
    this.state.status = "running";
    this.state.publishOnly = false;
    this.claimNext();
  }

  command(type, payload = {}, validateBinding) {
    // Invalidate a queued/late timer before waiting for any pending storage write.
    if (["PAUSE", "END", "RECONNECTING"].includes(type)) this.cancelTick();
    return this.enqueue(async () => {
      validateBinding?.();
      if (["MANUAL_DRAFT", "RESOLVE_MANUAL", "QUEUE_MANUAL", "WITHDRAW_MANUAL"].includes(type)) return this.manualDecision(type, payload);
      this.state.error = "";
      if (this.work?.manual && !["PAUSE", "END"].includes(type)) throw new Error("请等待当前评价处理完成。");
      if (this.state.reading && !["PAUSE", "END"].includes(type)) throw new Error("正在读取评价，请稍后操作或立即暂停。");
      switch (type) {
        case "START":
          if (this.state.status === "running") return this.snapshot();
          delete this.state.expiresAt;
          this.state.endReason = "";
          this.startProcessing();
          break;
        case "PAUSE":
          if (isActive(this.state) || this.work || this.state.status === "idle" || this.state.reviews.some(r => r.status === "approved")) {
            this.resetCurrent();
            this.state.status = "paused";
          }
          this.state.error = payload.reason || "";
          break;
        case "RECONNECTING":
          if (this.state.status === "running") {
            const dispatching = this.state.reviews.find(review => review.id === this.state.currentId)?.publishState === "dispatching";
            this.resetCurrent();
            this.state.status = dispatching ? "paused" : "recovering";
            if (dispatching) this.state.error = publishUncertain;
          }
          break;
        case "RECONNECTED":
          if (this.state.status === "recovering") this.startProcessing();
          break;
        case "END":
          this.resetCurrent();
          this.state.status = "ended";
          this.state.endReason = payload.reason || "已手动结束任务。";
          break;
        case "ADD":
        case "SAMPLES":
          if (type === "SAMPLES" && this.state.mode === "llm") throw new Error("请先清空店铺记录，再载入演示评价。");
          if (type === "ADD" && this.state.mode === "llm" && payload.attachments?.length) throw new Error("手动附件当前用于演示；真实生成请读取店铺评价附件。");
          const added = type === "ADD" ? [newReview(payload)] : demoReviews();
          if (this.state.mode === "llm") added[0].queueOrder = nextQueueOrder(this.state);
          this.state.reviews.push(...added);
          this.state.endReason = "";
          if (isFinished(this.state)) this.state.status = "idle";
          this.claimNext();
          break;
        case "RETRY_FAILED": {
          const selected = this.retryReviews(payload);
          let order = nextQueueOrder(this.state);
          for (const review of selected) {
            Object.assign(review, { status: "pending", retryAt: null, queueOrder: order++, retryId: crypto.randomUUID() });
          }
          delete this.state.expiresAt;
          this.state.endReason = "";
          if (isActive(this.state)) this.claimNext();
          else this.startProcessing();
          break;
        }
        case "MANUAL": {
          const review = this.getReview(payload.id);
          if (!["pending", "failed"].includes(review.status)) throw new Error("请先暂停当前处理，再标记尚未完成的评价。");
          review.status = "manual";
          review.manualSource = "operator";
          review.manualReason = String(payload.reason || "").trim() || MANUAL_REASON;
          if (review.publishState === "ready") review.publishState = "skipped";
          delete this.state.expiresAt;
          break;
        }
        case "ATTACHMENTS": {
          const review = this.getReview(payload.id);
          if (review.platformReview) throw new Error("店铺附件由评价页读取，不能用本地文件替换。");
          review.attachments = payload.attachments;
          break;
        }
        case "REMOVE": {
          const review = this.getReview(payload.id);
          if (!["pending", "failed"].includes(review.status)) throw new Error("只能移除待处理或失败的评价。");
          this.state.reviews = this.state.reviews.filter(item => item.id !== review.id);
          delete this.state.expiresAt;
          break;
        }
        case "UNDO_SKIP": {
          if (isActive(this.state) || this.work) throw new Error("请先暂停任务再撤销跳过。");
          const review = this.getReview(payload.id);
          if (!canUndoSkip(review)) throw new Error("该评价不能撤销跳过。");
          Object.assign(review, { status: "pending", completedAt: null, reply: "", retryAt: null, queueOrder: nextQueueOrder(this.state) });
          delete review.skip;
          delete review.publishState;
          if (isFinished(this.state)) this.state.status = "idle";
          break;
        }
        case "CLEAR": {
          if (isActive(this.state)) throw new Error("请先暂停任务，再清空记录。");
          const paused = this.state.status === "paused";
          const retained = payload.all === true ? [] : this.state.reviews.filter(r => r.confirmation || r.status === "manual" || r.publishState === "checking");
          const { mode, reviewSource, checkpointId } = this.state;
          const costEpoch = (this.state.costEpoch || 0) + 1;
          if (this.state.mode === "llm") {
            const status = this.state.status;
            this.state.status = "ended";
            try { await this.syncRun(); }
            finally { this.state.status = status; }
          }
          this.cancelTick();
          const cleared = { ...emptyTask(), revision: this.state.revision + 1, generation: this.generation,
            costEpoch, status: paused ? "paused" : "idle" };
          if (retained.length) Object.assign(cleared, { mode, reviewSource, checkpointId, reviews: retained });
          // A rejected clear must leave both the in-memory and durable draft intact.
          await this.save(structuredClone(cleared));
          this.state = cleared;
          this.onChange();
          return this.snapshot();
        }
        default:
          throw new Error("无法识别这个操作，请重新打开侧边栏后重试。");
      }
      await this.commit();
      return this.snapshot();
    });
  }

  retryReviews(payload) {
    const selected = payload?.all === true && Object.keys(payload).length === 1 ? this.state.reviews.filter(review => review.status === "failed") :
      typeof payload?.id === "string" && Object.keys(payload).length === 1 ? [this.getReview(payload.id)] : [];
    if (!selected.length || selected.some(review => review.status !== "failed")) throw new Error("没有可重试的失败评价，请刷新列表。");
    return selected;
  }

  getReview(id) {
    const review = this.state.reviews.find(item => item.id === id);
    if (!review) throw new Error("这条评价已经不存在，请刷新列表。");
    return review;
  }
}
