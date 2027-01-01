function normalized(prompt) {
  return String(prompt || "").trim().toLowerCase();
}

function result(workflow, mutationMode = "read-only", explicitActions = []) {
  return { skill: "github-delivery", workflow, mutationMode, explicitActions };
}

const SIMPLIFY_REQUEST = /\b(simplify|simplification|cleanup|clean up|deduplicate|dedupe|reduce duplication)\b/;
const SKIP_SIMPLIFY_REQUEST = /\b(?:without|skip|don't|dont|do not)\s+simplify\b/;
const NO_COMMENTS_REQUEST = /\b(no-comments|strip comments|comment sicko|comment inspector)\b/;
const SKIP_NO_COMMENTS_REQUEST = /\b(?:skip|without)\s+no-comments\b|\bkeep source comments\b|\bdon'?t strip comments\b|\bdo not strip comments\b/;
const MERGE_INTENT = /\b(merge|ship)\b/;
const MERGE_READY_PHRASE = /\bmerge[- ]?ready\b/g;
const NEGATED_MERGE_INTENT = /\b(?:do not|don't|dont|never|without)\s+(?:merge|merging|ship|shipping)\b/;
const DELIBERATIVE_MERGE = /\b(?:should|can|could|would)\s+(?:i|we)\b[\s\S]*\b(?:merge|ship)\b|\b(?:why can't|why can’t|when should)\s+(?:i|we)\b[\s\S]*\b(?:merge|ship)\b|\b(?:what happens if|what if)\b[\s\S]*\b(?:merge|ship)\b|\bbefore\s+(?:i|we)\s+(?:merge|ship)\b/;
const DEFERRED_MERGE_AUTHORITY = /\b(?:merge|ship)\b[\s\S]*\b(?:only\s+)?(?:after|when|if)\s+(?:i|we)\s+(?:later\s+)?(?:confirm|approve|say\s+so|give\s+(?:you\s+)?(?:the\s+)?go-ahead)\b|\b(?:merge|ship)\b[\s\S]*\bafter\s+(?:asking|checking\s+with)\s+me\b|\b(?:ask|check\s+with)\s+me\s+(?:again\s+)?before\s+(?:you\s+)?(?:merge|ship)\b|\b(?:wait|hold)\s+(?:for\s+)?my\s+(?:confirmation|approval)\b/;
const ASSISTANT_MERGE_REQUEST = /^(?:please\s+)?(?:merge|ship)\b|\b(?:and|then)\s+(?:please\s+)?(?:merge|ship)\b|\bautonomous(?:ly)?\s+(?:please\s+)?(?:merge|ship)\b|\b(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:merge|ship)\b|\b(?:i want|i need|i'd like|i would like)\s+you\s+to\s+(?:merge|ship)\b|\bgo ahead(?:\s+and)?\s+(?:merge|ship)\b/;
const AUTONOMOUS_WATCH_WORDING = /\bautonomous(ly)?\b|\bauto[- ]?fix\b|\bfix and merge without asking\b/;
const PR_REFERENCE = /\b(?:pr|pull request)\s*#?\d+\b/;
const PR_WORD = /\b(?:pr|pull request)\b/;
const APPROVE_PR_INTENT = /\bapprove\b/;
const NEGATED_APPROVE_INTENT = /\b(?:do not|don't|dont|never|without)\s+approv(?:e|ing)\b/;
const DELIBERATIVE_APPROVE = /\b(?:should|can|could|would)\s+(?:i|we)\b[\s\S]*\bapprove\b|\b(?:why can't|why can’t|when should)\s+(?:i|we)\b[\s\S]*\bapprove\b/;
const FULL_REVIEW_REQUEST = /\b(full[- ]review|review .* for real bugs|usefulness verdict)\b/;
const REVIEW_PREPARATION_REQUEST = /\b(review|re-review|review again|look over|look through)\b/;
const REVIEW_PUBLICATION_REQUEST = /\b(?:post|publish|leave|submit)\b[\s\S]{0,80}\b(?:verdict|review(?: comment)?)\b/;
const DIRECT_VERDICT_COMMENT = /^(?:please\s+)?full[- ]review (?:on )?(?:pr|pull request)\s*#?\d+\b[^.!?:]{0,180}\b(?:and|then)\s+(?:please\s+)?comment with (?:a|the|your) verdict(?:[.!]\s+(?:use subagents|request changes if needed))*[.!]?$/;
const DEFERRED_REVIEW = /\b(?:if|after|when|once|until|unless)\s+(?:i|we)\s+(?:later\s+)?(?:approve|confirm|say so|give (?:you )?(?:the )?go-ahead)\b/;
const PUBLICATION_HOLD = /\?|\b(?:wait|hold|defer|pause|later|first ask|confirm|confirmation|approval|permission|ask me|check with me|before|after|when|until|unless|if (?:i|we)|go[- ]ahead|private|read[- ]only|dry[- ]run|without|never|not|don['’]?t|no (?:public |verdict )?(?:comments?|posts?|publishing)|should i|should we)\b/;
const FIX_REVIEW_REQUEST = /\b(fix|address)\b[\s\S]*(review|coderabbit|codex|comment|feedback)/;
const EXPLICIT_GREEN_REQUEST = /\b(?:make|get)\s+(?:pr|pull request)\s*#?\d+\s+green\b|\bfix\s+(?:the\s+)?(?:ci|failing checks?)\s+(?:on|for)\s+(?:pr|pull request)\s*#?\d+\b/;
const WATCH_PR_REQUEST = /\b(watch|monitor|babysit|keep an eye on)\b[\s\S]*\b(?:pr|pull request)\b/;
const CONTEXTUAL_GREEN_REQUEST = /^(?:please\s+)?(?:(?:make|get)\s+(?:this|it)\s+green|fix\s+(?:the\s+)?(?:ci|failing checks?))[.!?]*$/;
const ISSUE_CREATE_REQUEST = /\b(?:create|file)\b[\s\S]{0,120}\b(?:issue|issues|ticket|tickets|bug report|bug reports)\b|\bopen\s+(?:a|an|new)\b[\s\S]{0,80}\b(?:issue|ticket|bug report)\b/;
const FOLLOW_UP_ISSUE_REQUEST = /\bfollow[- ]?up\s+(?:issue|ticket)\b/;
const CREATE_PR_FOR_ISSUE_REQUEST = /\b(?:create|open)\b[\s\S]*\b(?:pr|pull request)\b[\s\S]*\b(?:issue|#\d+)\b/;
const IMPLEMENT_ISSUE_REQUEST = /\b(?:implement|fix|address|solve|resolve)\b[\s\S]{0,180}\b(?:issue|#\d+)\b|\b(?:issue|#\d+)\b[\s\S]{0,180}\b(?:implement|fix|address|solve|resolve)\b/;
const CREATE_PR_REQUEST = /\b(?:create|open|make)\b[\s\S]{0,120}\b(?:pr|pull request)\b/;
const RESEARCH_ISSUE_REQUEST = /\b(?:research|investigate)\b[\s\S]*\b(?:issue|issues|#\d+)\b/;
const OPEN_WORK_REQUEST = /\b(?:what do i have open|what(?:'s| is) in review|show (?:me )?my open (?:prs|pull requests)|list (?:me )?my open (?:prs|pull requests)|open (?:pr|pull request) standup|open[- ]work standup|my open work)\b/;
const WORK_ITEM_KEY = /\b[A-Z][A-Z0-9]*-\d+\b/i;
const WORK_ITEM_STATUS_REQUEST = /\b(?:what(?:'s| is) left|status|where is|where's|inspect|check|show me)\b/;
const WORK_ITEM_DELIVERY_REQUEST = /\b(?:ship|deliver|work on|implement|fix|finish|complete|take)\b|\b(?:create|open)\b[\s\S]{0,80}\b(?:pr|pull request)\b/;
const WORK_ITEM_PUBLICATION_REQUEST = /\b(?:ship|deliver)\b|\b(?:create|open)\b[\s\S]{0,80}\b(?:pr|pull request)\b/;
const CONSOLIDATE_PR_REQUEST = /\b(?:consolidate|cluster|triage|competing|overlapping|duplicate)\b[\s\S]{0,120}\b(?:prs|pull requests)\b|\b(?:prs|pull requests)\b[\s\S]{0,120}\b(?:competing|overlapping|duplicates?)\b/;
const MULTI_BASE_REQUEST = /\b(?:backport|back-port|port)\b[\s\S]{0,180}\b(?:pr|pull request)\s*#?\d+\b|\b(?:pr|pull request)\s*#?\d+\b[\s\S]{0,180}\b(?:backport|back-port|port)\b/;
const DELIVERY_NAME = /\bgithub[- ]?delivery\b/;
const DELIVERY_UPDATE = /\b(update|upgrade)\b[\s\S]*\bgithub[- ]?delivery\b|\bgithub[- ]?delivery\b[\s\S]*\b(update|upgrade|latest stable release)\b/;
const DELIVERY_CONFIG = /\b(set ?up|install|configure|configuration|settings?|protection mode|windows hello)\b[\s\S]*\bgithub[- ]?delivery\b|\bgithub[- ]?delivery\b[\s\S]*\b(set ?up|install|configure|configuration|settings?|protection mode|windows hello)\b/;
const SPEC_STANDARDS_REQUEST = /\b(?:spec(?:ification)? and standards review|standards review|spec(?:ification)? review)\b/;
const STACKED_PR_REQUEST = /\b(?:stacked prs?|pr stack|restack|open pr stack|bottom pr in (?:my|the) stack|retarget (?:and rebase )?the children|manage[- ]stacked[- ]prs)\b/;
const AGENT_BRIEF_REQUEST = /\b(?:ready[- ]for[- ]agent|agent brief|issue contract)\b/;
const ISSUE_TRIAGE_REQUEST = /\btriage\b[\s\S]{0,80}\b(?:issue|issues|ticket|tickets)\b|\b(?:issue|issues|ticket|tickets)\b[\s\S]{0,80}\btriage\b/;
const QA_INTAKE_REQUEST = /\bqa intake\b|\bfile\b[\s\S]{0,80}\breproducible\b[\s\S]{0,80}\bbug report/;
const PRD_REQUEST = /\b(?:create|write|draft|prepare)\b[\s\S]{0,120}\b(?:prd|product requirements? document)\b|\b(?:turn|convert)\b[^.!?\r\n]{1,120}\binto\s+(?:a\s+)?(?:prd|product requirements? document)\b/;
const REFACTOR_PLAN_REQUEST = /\b(?:create|write|draft|prepare)\b[\s\S]{0,120}\b(?:refactor(?:ing)? (?:request|rfc|plan)|tiny[- ]commit plan)\b/;
const CONFLICT_REQUEST = /\b(?:merge conflicts?|git conflicts?|resolve(?:\s+the)?(?:\s+merge)?\s+conflicts?)\b/;
const OUT_OF_SCOPE_REQUEST = /\b(?:out of scope|rejected enhancement|not now)\b/;
const SKILL_AUTHORING_REQUEST = /\b(?:create|author|write|edit|update|modify|change|fix|harden|extend|refactor|test|validate|debug|repair|audit)\b[\s\S]{0,160}\b(?:agent\s+)?skill\b|\b(?:agent\s+)?skill\b[\s\S]{0,160}\b(?:create|author|write|edit|update|modify|change|fix|harden|extend|refactor|test|validate|debug|repair|audit)\b/;
const GIT_WORKFLOW_REQUEST = /\b(?:commit message|commit these changes|commit the changes|organize(?: the)? commits?|organise(?: the)? commits?|split(?: the)? commits?|squash(?: the)? commits?|reword(?: the)? commits?|reorder(?: the)? commits?|branch naming|create (?:a )?(?:git )?branch|git hygiene|git bisect|git blame|git log)\b/;
const GIT_WORKFLOW_MUTATION_REQUEST = /\b(?:commit these changes|commit the changes|organize(?: the)? commits?|organise(?: the)? commits?|split(?: the)? commits?|squash(?: the)? commits?|reword(?: the)? commits?|reorder(?: the)? commits?|create (?:a )?(?:git )?branch)\b/;
const VERSIONING_RELEASE_REQUEST = /\b(?:semver|semantic version(?:ing)?|version bump|bump (?:the )?version|next (?:release )?version|update (?:the )?changelog|write (?:the )?changelog|prepare (?:a |the )?release|release prep(?:aration)?|tag planning|release tag)\b/;
const VERSIONING_RELEASE_MUTATION_REQUEST = /\b(?:version bump|bump (?:the )?version|update (?:the )?changelog|write (?:the )?changelog|prepare (?:a |the )?release)\b/;

export const PUBLIC_ROUTE_HANDOFFS = Object.freeze([
  "split-to-prs",
  "finishing-a-development-branch",
]);

export const ROUTABLE_WORKFLOWS = Object.freeze([
  "references/update.md",
  "references/configuration.md",
  "references/git-workflow.md",
  "references/versioning-release.md",
  "references/open-work-status.md",
  "references/consolidate-prs.md",
  "references/multi-base-delivery.md",
  "references/work-item-delivery.md",
  "references/stacked-prs.md",
  "references/prepare-and-merge-pr.md",
  "references/approve-pr.md",
  "references/merge-pr.md",
  "references/status.md",
  "references/supersede-pr.md",
  "references/overtake-pr.md",
  "references/spec-standards-review.md",
  "references/full-review-pr.md",
  "references/no-comments.md",
  "references/simplify-pr.md",
  "references/security-review.md",
  "references/re-review-pr.md",
  "references/watch-pr.md",
  "references/create-pr-for-issue.md",
  "references/create-pr-from-local-work.md",
  "references/research-issue.md",
  "references/issue-workflows.md",
  "references/agent-brief.md",
  "references/out-of-scope.md",
  "references/resolve-conflicts.md",
  "references/fix-pr-bots.md",
]);

function hasExplicitSimplifyIntent(text) {
  return SIMPLIFY_REQUEST.test(text) && !SKIP_SIMPLIFY_REQUEST.test(text);
}

function prepareAndMergeActions(text) {
  const actions = ["merge_pr", "post_comment", "post_issue_comment", "close_linked_issue"];
  if (FIX_REVIEW_REQUEST.test(text) || hasExplicitSimplifyIntent(text) || EXPLICIT_GREEN_REQUEST.test(text)) {
    actions.unshift("push_code");
  }
  return actions;
}

function workItemDeliveryActions(text) {
  const actions = [];
  if (WORK_ITEM_PUBLICATION_REQUEST.test(text)) actions.push("push_code", "create_pr");
  if (hasExplicitMergeIntent(text)) {
    actions.push("merge_pr", "post_comment", "post_issue_comment", "close_linked_issue");
  }
  return [...new Set(actions)];
}

function multiBaseDeliveryActions(text) {
  const actions = ["push_code", "create_pr"];
  if (hasExplicitMergeIntent(text)) {
    actions.push("merge_pr", "post_comment", "post_issue_comment", "close_linked_issue");
  }
  return actions;
}

const ATTRIBUTED_UNTRUSTED_SPAN =
  /\b(?:(?:a|the)\s+)?(?:(?:coderabbit|bot|github|reviewer|review)\s+)?(?:comments?|pr body|pull request body|issue body|issue description|repository text|repo text|title\/body|readme|commit messages?)\s+(?:says|said|contains|claims?)\s*:\s*[\s\S]*?(?:\n\n|$)/gi;

function unquotedText(text) { return text.replace(/"[^"\n]*"|`[^`\n]*`|'[^'\n]*'/g, " "); }
function stripAttributedUntrustedText(text) {
  return String(text).replace(ATTRIBUTED_UNTRUSTED_SPAN, " ");
}
function mergeText(text) { return unquotedText(text).replace(MERGE_READY_PHRASE, ""); }

function hasActivePullRequestContext(context) {
  return context?.activePullRequest === true ||
    Number.isInteger(context?.activePrNumber) ||
    Number.isInteger(context?.activePullRequest?.number);
}

function hasExplicitApproveIntent(text, context) {
  const candidate = stripAttributedUntrustedText(text);
  if (!APPROVE_PR_INTENT.test(candidate)) return false;
  if (!(PR_REFERENCE.test(candidate) || (PR_WORD.test(candidate) && hasActivePullRequestContext(context)))) return false;
  if (NEGATED_APPROVE_INTENT.test(candidate)) return false;
  if (DEFERRED_REVIEW.test(candidate)) return false;
  if (DELIBERATIVE_APPROVE.test(candidate)) return false;
  if (DEFERRED_MERGE_AUTHORITY.test(candidate)) return false;
  return true;
}

export function hasExplicitMergeIntent(prompt) {
  const text = normalized(prompt);
  const candidate = mergeText(stripAttributedUntrustedText(text));
  if (!MERGE_INTENT.test(candidate)) return false;
  if (NEGATED_MERGE_INTENT.test(candidate)) return false;
  if (DELIBERATIVE_MERGE.test(candidate)) return false;
  if (DEFERRED_MERGE_AUTHORITY.test(candidate)) return false;
  return ASSISTANT_MERGE_REQUEST.test(candidate);
}

export function issueCreationActionForPrompt(prompt) {
  const text = normalized(prompt);
  if (!text || CREATE_PR_FOR_ISSUE_REQUEST.test(text) || !ISSUE_CREATE_REQUEST.test(text)) return null;
  return FOLLOW_UP_ISSUE_REQUEST.test(text) ? "create_follow_up_issue" : "create_issue";
}

function isAutonomousWatchMergeRequest(text) {
  return WATCH_PR_REQUEST.test(text) && hasExplicitMergeIntent(text) && AUTONOMOUS_WATCH_WORDING.test(text);
}

function isPrepareAndMergeRequest(text) {
  if (!hasExplicitMergeIntent(text) || !PR_REFERENCE.test(text)) return false;
  return (
    FULL_REVIEW_REQUEST.test(text)
    || REVIEW_PREPARATION_REQUEST.test(text)
    || FIX_REVIEW_REQUEST.test(text)
    || hasExplicitSimplifyIntent(text)
    || EXPLICIT_GREEN_REQUEST.test(text)
    || WATCH_PR_REQUEST.test(text)
  );
}

function isRequestedPreparation(text) {
  return (
    FULL_REVIEW_REQUEST.test(text)
    || FIX_REVIEW_REQUEST.test(text)
    || (hasExplicitSimplifyIntent(text) && PR_REFERENCE.test(text))
    || EXPLICIT_GREEN_REQUEST.test(text)
    || WATCH_PR_REQUEST.test(text)
  );
}

function isMergeDiscussion(text) {
  const candidate = stripAttributedUntrustedText(text);
  return (
    PR_REFERENCE.test(candidate) &&
    MERGE_INTENT.test(candidate.replace(MERGE_READY_PHRASE, "")) &&
    !hasExplicitMergeIntent(candidate) &&
    !CONFLICT_REQUEST.test(candidate) &&
    !(isRequestedPreparation(candidate) && NEGATED_MERGE_INTENT.test(mergeText(candidate)))
  );
}

function isOpenWorkRequest(text) {
  return !PR_REFERENCE.test(text) && OPEN_WORK_REQUEST.test(text);
}

function isWorkItemRequest(text) {
  return WORK_ITEM_KEY.test(text) && !PR_REFERENCE.test(text) && (WORK_ITEM_STATUS_REQUEST.test(text) || WORK_ITEM_DELIVERY_REQUEST.test(text));
}

export function routeShippingGithubPrompt(prompt, context = {}) {
  const text = normalized(prompt);
  if (!text) return null;

  if (/(local|before .*pull request|before .*\bpr\b)/.test(text) && /(unit test|vitest|merge conflict|debug)/.test(text)) return null;
  if (SKILL_AUTHORING_REQUEST.test(text) || /skill-ratchet|pdf table extraction/.test(text)) return null;

  if (DELIVERY_NAME.test(text) && DELIVERY_UPDATE.test(text)) {
    return result("references/update.md", "read-only", []);
  }
  if (DELIVERY_NAME.test(text) && DELIVERY_CONFIG.test(text)) {
    return result("references/configuration.md", "read-only", []);
  }
  const trustedRoutingText = stripAttributedUntrustedText(text);
  if (!FULL_REVIEW_REQUEST.test(text) && VERSIONING_RELEASE_REQUEST.test(trustedRoutingText)) {
    return result(
      "references/versioning-release.md",
      VERSIONING_RELEASE_MUTATION_REQUEST.test(trustedRoutingText) ? "maintainer" : "read-only",
      [],
    );
  }
  if (!FULL_REVIEW_REQUEST.test(text) && GIT_WORKFLOW_REQUEST.test(trustedRoutingText)) {
    return result(
      "references/git-workflow.md",
      GIT_WORKFLOW_MUTATION_REQUEST.test(trustedRoutingText) ? "maintainer" : "read-only",
      [],
    );
  }
  if (isOpenWorkRequest(text)) {
    return result("references/open-work-status.md", "read-only", []);
  }
  if (CONSOLIDATE_PR_REQUEST.test(text) && !RESEARCH_ISSUE_REQUEST.test(text)) {
    return result("references/consolidate-prs.md", "read-only", []);
  }
  if (MULTI_BASE_REQUEST.test(text)) {
    return result("references/multi-base-delivery.md", "maintainer", multiBaseDeliveryActions(text));
  }
  if (isWorkItemRequest(text)) {
    const readOnly = WORK_ITEM_STATUS_REQUEST.test(text) && !WORK_ITEM_DELIVERY_REQUEST.test(text);
    return result(
      "references/work-item-delivery.md",
      readOnly ? "read-only" : "maintainer",
      readOnly ? [] : workItemDeliveryActions(text),
    );
  }
  if (CONFLICT_REQUEST.test(text)) {
    return result("references/resolve-conflicts.md", "maintainer", ["push_code"]);
  }
  if (STACKED_PR_REQUEST.test(text)) {
    return result(
      "references/stacked-prs.md",
      hasExplicitMergeIntent(text) ? "maintainer" : "read-only",
      hasExplicitMergeIntent(text) ? ["merge_pr", "post_comment"] : [],
    );
  }

  const approveRequested = hasExplicitApproveIntent(text, context);
  if (approveRequested && hasExplicitMergeIntent(text)) {
    return result("references/merge-pr.md", "maintainer", [
      "approve_pr",
      "merge_pr",
      "post_comment",
      "post_issue_comment",
      "close_linked_issue",
    ]);
  }
  if (approveRequested) {
    return result("references/approve-pr.md", "review", ["approve_pr"]);
  }

  if (isAutonomousWatchMergeRequest(text)) {
    const actions = ["merge_pr"];
    if (/\bauto[- ]?fix\b/.test(text) || FIX_REVIEW_REQUEST.test(text)) actions.unshift("push_code");
    return result("references/watch-pr.md", "autonomous", actions);
  }
  if (isPrepareAndMergeRequest(text)) return result("references/prepare-and-merge-pr.md", "maintainer", prepareAndMergeActions(text));
  if (hasExplicitMergeIntent(text) && (PR_REFERENCE.test(text) || /^merge it\b/.test(text) || /^ship it\b/.test(text))) {
    return result("references/merge-pr.md", "maintainer", ["merge_pr", "post_comment", "post_issue_comment", "close_linked_issue"]);
  }
  // Match a direct user clause following the PR references. A negative merge
  // instruction does not cancel a separately requested replacement closure.
  const direct = unquotedText(trustedRoutingText);
  const close = /[.;!]\s+(?:please\s+)?close\s+#(\d+)\s+in favou?r of\s+#(\d+)(?:\s*[,—-]\s*(?:but\s+)?do not merge(?: it)?)?[.!]?\s*$/.exec(direct);
  if (close) {
    const pair = /^(?:pr|pull request)\s*#?(\d+)(?: is obsolete)?(?:[.;,]| and)\s+(?:pr|pull request)\s*#?(\d+)(?: carries the work)?$/.exec(direct.slice(0, close.index).trim());
    if (!pair || pair[1] !== close[1] || pair[2] !== close[2] || close[1] === close[2]) {
      return result("references/status.md", "read-only", []);
    }
    return result("references/supersede-pr.md", "maintainer", ["close_pr"]);
  }
  if (isMergeDiscussion(text)) return result("references/status.md", "read-only", []);

  if (/\b(supersede|supersedes|replace|replaces|in favor of|in favour of)\b[\s\S]*\b(?:pr|pull request)\b/.test(text)) {
    return result("references/supersede-pr.md", "maintainer", ["close_pr", "post_comment"]);
  }
  if (/\b(overtake|take over|maintainer overtake|take it over)\b[\s\S]*\b(?:pr|pull request)\b/.test(text)) {
    return result("references/overtake-pr.md", "maintainer", ["push_code", "post_comment", "close_pr"]);
  }
  if (PR_REFERENCE.test(direct) &&
      /(?:[.;!]\s+)as (?:a )?maintainer,?\s+i (?:want to|will) take it over(?: and finish it)?[.!]?$/.test(direct)) {
    return result("references/overtake-pr.md", "maintainer", []);
  }
  if (SPEC_STANDARDS_REQUEST.test(text) && PR_WORD.test(text)) {
    return result("references/spec-standards-review.md", "review");
  }
  if (FULL_REVIEW_REQUEST.test(text)) {
    const simplifyRequested = hasExplicitSimplifyIntent(text);
    const maintainerRequested = /\bfix\b/.test(text) || simplifyRequested;
    const publicationText = direct.replace(NEGATED_MERGE_INTENT, "")
      .replace(SKIP_SIMPLIFY_REQUEST, "").replace(SKIP_NO_COMMENTS_REQUEST, "");
    const publishRequested = !DEFERRED_REVIEW.test(publicationText) && !PUBLICATION_HOLD.test(publicationText) &&
      (REVIEW_PUBLICATION_REQUEST.test(direct) || DIRECT_VERDICT_COMMENT.test(direct));
    const actions = [];
    if (simplifyRequested) actions.push("push_code");
    if (publishRequested) actions.push("post_comment");
    return result(
      "references/full-review-pr.md",
      maintainerRequested ? "maintainer" : publishRequested ? "review" : "read-only",
      actions,
    );
  }
  if (
    NO_COMMENTS_REQUEST.test(text)
    && PR_REFERENCE.test(text)
    && !SKIP_NO_COMMENTS_REQUEST.test(text)
  ) {
    return result("references/no-comments.md", "maintainer", ["push_code"]);
  }
  if (hasExplicitSimplifyIntent(text) && PR_REFERENCE.test(text)) return result("references/simplify-pr.md", "maintainer", ["push_code"]);
  if (/\b(?:security review|review security)\b/.test(text)) return result("references/security-review.md", "review");
  if (/\b(re-review|review again|recheck .*review)\b/.test(text)) return result("references/re-review-pr.md", "review");
  if (WATCH_PR_REQUEST.test(text)) {
    return result("references/watch-pr.md", AUTONOMOUS_WATCH_WORDING.test(text) ? "autonomous" : "read-only");
  }
  if (CREATE_PR_FOR_ISSUE_REQUEST.test(text) || IMPLEMENT_ISSUE_REQUEST.test(text)) {
    return result("references/create-pr-for-issue.md", "maintainer");
  }
  if (CREATE_PR_REQUEST.test(text) && !PR_REFERENCE.test(text)) return result("references/create-pr-from-local-work.md", "maintainer", ["push_code", "create_pr"]);
  if (RESEARCH_ISSUE_REQUEST.test(text)) return result("references/research-issue.md", "review");
  if (PRD_REQUEST.test(text) || REFACTOR_PLAN_REQUEST.test(text)) {
    return result("references/issue-workflows.md", "maintainer");
  }

  const issueCreationAction = issueCreationActionForPrompt(text);
  if (issueCreationAction) return result("references/issue-workflows.md", "maintainer", [issueCreationAction]);
  if (ISSUE_TRIAGE_REQUEST.test(text) && !CONSOLIDATE_PR_REQUEST.test(text)) {
    return result("references/issue-workflows.md", "maintainer");
  }
  if (QA_INTAKE_REQUEST.test(text)) {
    return result("references/issue-workflows.md", "maintainer");
  }
  if (AGENT_BRIEF_REQUEST.test(text)) {
    return result("references/agent-brief.md", "maintainer");
  }
  if (OUT_OF_SCOPE_REQUEST.test(text)) {
    return result("references/out-of-scope.md", "read-only");
  }

  if (
    FIX_REVIEW_REQUEST.test(text) ||
    EXPLICIT_GREEN_REQUEST.test(text) ||
    (hasActivePullRequestContext(context) && CONTEXTUAL_GREEN_REQUEST.test(text)) ||
    /\bmake\b[\s\S]*\b(?:pr|pull request)\b[\s\S]*\bmerge[- ]?ready\b/.test(text)
  ) {
    return result("references/fix-pr-bots.md", "maintainer", ["push_code"]);
  }
  if (REVIEW_PREPARATION_REQUEST.test(text) && PR_REFERENCE.test(text)) {
    return result("references/full-review-pr.md", "read-only", []);
  }
  if (/\b(what(?:'s| is) left|status|merge[- ]?ready\?|is .* ready)\b/.test(text) && PR_WORD.test(text)) return result("references/status.md", "read-only");
  return null;
}
