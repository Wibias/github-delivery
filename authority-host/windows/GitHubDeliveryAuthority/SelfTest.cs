using System.Security.Cryptography;
using System.Text.Json;
using Windows.Security.Credentials.UI;

namespace GitHubDeliveryAuthority;

internal static class SelfTest
{
    private const string ExpectedMergeScope = "4513a56e7639d6f8e83e8e43b8af2cb305b06674259527488595b8bef4040d60";
    private const string ExpectedPushScopeNone = "3f709285ecf97bdc71fef30467b43fb073c5be923c2c2e0589aaa1f42a286149";
    private const string ExpectedPushScopeRestack = "a98e603c0df482df40343d78e2b5617941430102bbbc9bd4e01b2c3ae3b230d2";
    private const string ExpectedPushScopeConflicts = "5e0e1755947ce47e871b1a6a60c22f5e4ab22a0d49477ff95016a79a6819ab21";
    private const string ExpectedPushScopeSimplifyPr = "1eb711f613caec7c21f691e24e21a5c8edd465f428d14cfcb1d02f49662ec268";
    private const string ExpectedRecordRewriteBaselineScope = "0a17346b1b7e27c7ca08d0a51295f9d0412a3bf47538a861fcd1502e8d1fd416";

    public static int Run()
    {
        try
        {
            ScopeFixture();
            GrantFixture();
            LedgerFixture();
            BranchLeaseAndAuditFixture();
            AuditDayFixture();
            ControlCenterSettingsFixture();
            PrSessionFixture();
            ClassifierFixture();
            BusyGateFixture();
            HelloFailureFixture();
            HelloReadinessFixture();
            SetupRoutingFixture();
            Console.WriteLine("windows-authority-self-test: PASS");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"windows-authority-self-test: FAIL: {error.Message}");
            return 1;
        }
    }

    private static void ScopeFixture()
    {
        using var document = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"merge_pr","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","pr":105,"expectedHead":"71ac000000000000000000000000000000000001","expectedBase":"main","expectedBaseOid":"72ac000000000000000000000000000000000001","mergeMethod":"merge"}
            """);
        var actual = ScopeCanonicalizer.ScopeSha256(document.RootElement);
        Assert(actual == ExpectedMergeScope, $"scope fixture mismatch: {actual}");

        using var branchA = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"merge_pr","mutationMode":"maintainer","repo":"Wibias/github-delivery","pr":105,"expectedHead":"71ac000000000000000000000000000000000001","expectedBase":"main","expectedBaseOid":"72ac000000000000000000000000000000000001","authorityBranch":"feature/a","mergeMethod":"merge"}
            """);
        using var branchB = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"merge_pr","mutationMode":"maintainer","repo":"Wibias/github-delivery","pr":105,"expectedHead":"71ac000000000000000000000000000000000001","expectedBase":"main","expectedBaseOid":"72ac000000000000000000000000000000000001","authorityBranch":"feature/b","mergeMethod":"merge"}
            """);
        Assert(
            ScopeCanonicalizer.ScopeSha256(branchA.RootElement) != ScopeCanonicalizer.ScopeSha256(branchB.RootElement),
            "branch must change the exact authority scope");

        using var pushNone = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true}
            """);
        using var pushRestack = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":"restack"}
            """);
        using var pushConflicts = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":"conflicts"}
            """);
        using var pushSimplifyPr = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":"simplify-pr"}
            """);
        var pushNoneHash = ScopeCanonicalizer.ScopeSha256(pushNone.RootElement);
        var pushRestackHash = ScopeCanonicalizer.ScopeSha256(pushRestack.RootElement);
        var pushConflictsHash = ScopeCanonicalizer.ScopeSha256(pushConflicts.RootElement);
        var pushSimplifyHash = ScopeCanonicalizer.ScopeSha256(pushSimplifyPr.RootElement);
        Assert(pushNoneHash == ExpectedPushScopeNone, $"push none fixture mismatch: {pushNoneHash}");
        Assert(pushRestackHash == ExpectedPushScopeRestack, $"push restack fixture mismatch: {pushRestackHash}");
        Assert(pushConflictsHash == ExpectedPushScopeConflicts, $"push conflicts fixture mismatch: {pushConflictsHash}");
        Assert(pushSimplifyHash == ExpectedPushScopeSimplifyPr, $"push simplify-pr fixture mismatch: {pushSimplifyHash}");
        Assert(
            pushNoneHash != pushRestackHash && pushRestackHash != pushConflictsHash && pushConflictsHash != pushSimplifyHash,
            "rewrite exemptions must change the exact push authority scope");

        using var recordBaseline = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"record_rewrite_baseline","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"}
            """);
        var recordBaselineHash = ScopeCanonicalizer.ScopeSha256(recordBaseline.RootElement);
        Assert(recordBaselineHash == ExpectedRecordRewriteBaselineScope, $"record rewrite baseline fixture mismatch: {recordBaselineHash}");

        using var pushEmpty = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":""}
            """);
        Assert(ScopeCanonicalizer.ScopeSha256(pushEmpty.RootElement) == ExpectedPushScopeNone, "empty rewrite exemption must hash as omitted");
        Assert(!MutationClassifier.HasRewriteExemption(pushEmpty.RootElement), "empty rewrite exemption must stay absent for leases");
        Assert(MutationClassifier.IsBranchLeaseEligible(pushEmpty.RootElement), "empty rewrite exemption must remain branch-lease eligible");

        AssertRejectedRewriteExemption(
            "PaddedRestack",
            """{"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":" restack "}""");
        AssertRejectedRewriteExemption(
            "WhitespaceOnly",
            """{"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":" "}""");
        AssertRejectedRewriteExemption(
            "UnknownAmend",
            """{"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":"amend"}""");
        AssertRejectedRewriteExemption(
            "MalformedArray",
            """{"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":["restack"]}""");
        AssertRejectedRewriteExemption(
            "MalformedObject",
            """{"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":{"kind":"restack"}}""");
        AssertRejectedRewriteExemption(
            "MalformedNumber",
            """{"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":1}""");
        AssertRejectedRewriteExemption(
            "MalformedBoolean",
            """{"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":true}""");
    }

    private static void AssertRejectedRewriteExemption(string label, string json)
    {
        using var document = JsonDocument.Parse(json);
        try
        {
            ScopeCanonicalizer.ScopeSha256(document.RootElement);
            throw new Exception($"{label} scope unexpectedly succeeded");
        }
        catch (AuthorityException error) when (error.Code == "authority_scope_rewrite_exemption_invalid")
        {
        }
        try
        {
            MutationClassifier.HasRewriteExemption(document.RootElement);
            throw new Exception($"{label} classifier unexpectedly succeeded");
        }
        catch (AuthorityException error) when (error.Code == "authority_scope_rewrite_exemption_invalid")
        {
        }
    }

    private static void GrantFixture()
    {
        using var signer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var publicPem = signer.ExportSubjectPublicKeyInfoPem();
        var now = 1_786_150_000L;
        using var payload = JsonDocument.Parse($$"""
            {"version":1,"alg":"ES256","kid":"self-test","aud":"github-delivery","repo":"Wibias/github-delivery","action":"merge_pr","resource":{"pr":105,"expectedHead":"71ac000000000000000000000000000000000001"},"scopeSha256":"{{ExpectedMergeScope}}","batchId":"bch_test","batchIndex":0,"batchSha256":"{{new string('a', 64)}}","maxMutationMode":"maintainer","explicitInstruction":true,"issuedAt":{{now}},"expiresAt":{{now + 60}},"nonce":"gnt_test","redemption":"required","approvalMethod":"windows_hello"}
            """);
        var token = GrantCodec.CreateToken(payload.RootElement, signer);
        var record = new SigningKeyRecord("self-test", "ephemeral", publicPem, "active", now, null);
        var verified = GrantCodec.VerifyEs256(token, record, now + 1);
        Assert(verified.ScopeSha256 == ExpectedMergeScope, "grant verification scope mismatch");
    }

    private static void LedgerFixture()
    {
        var root = Path.Combine(Path.GetTempPath(), $"github-delivery-authority-self-test-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            using var store = new StateStore(Path.Combine(root, "authority.db"));
            var now = 1_786_150_000L;
            store.SetRepositoryAllowed("Wibias/github-delivery", true, now);
            Assert(store.IsRepositoryAllowed("Wibias/github-delivery"), "allowlist failed");
            store.InsertInitialSigningKey(new SigningKeyRecord("kid", "name", "pem", "active", now, null));
            store.RecordApprovalAndGrants(
                "apr_test", "bch_test", new string('a', 64), "Wibias/github-delivery", "windows_hello", now, now + 60,
                new[] { new GrantLedgerRecord("nonce", "bch_test", 0, "kid", "Wibias/github-delivery", "merge_pr", ExpectedMergeScope, now, now + 60) });
            var consumed = store.ConsumeGrant("nonce", "Wibias/github-delivery", ExpectedMergeScope, now + 1);
            Assert(consumed == now + 1, "consume time mismatch");
            try
            {
                store.ConsumeGrant("nonce", "Wibias/github-delivery", ExpectedMergeScope, now + 2);
                throw new Exception("second consumption unexpectedly succeeded");
            }
            catch (AuthorityException error) when (error.Code == "grant_already_consumed") { }
        }
        finally
        {
            try { Directory.Delete(root, recursive: true); } catch { }
        }
    }

    private static void BranchLeaseAndAuditFixture()
    {
        var root = Path.Combine(Path.GetTempPath(), $"github-delivery-authority-lease-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            using var store = new StateStore(Path.Combine(root, "authority.db"));
            const string repo = "Wibias/github-delivery";
            const string branch = "feature/lease-test";
            var now = 1_786_150_000L;

            var lease = store.CreateBranchLease(repo, branch, now, 1);
            Assert(store.TryGetActiveBranchLease(repo, branch, now + 1)?.LeaseId == lease.LeaseId, "branch lease exact scope missing");
            Assert(store.TryGetActiveBranchLease(repo, "feature/other", now + 1) is null, "branch lease crossed branch scope");
            Assert(store.TryGetActiveBranchLease("Other/repo", branch, now + 1) is null, "branch lease crossed repository scope");
            Console.WriteLine("branch_lease_scope");

            var used = store.TryUseActiveBranchLease(repo, branch, now + 2, 2);
            Assert(used?.LeaseId == lease.LeaseId, "atomic branch lease use failed");
            Assert(store.ListRecentAuditEvents().Any(entry => entry.EventType == "branch_lease_used" && entry.Branch == branch), "branch lease use was not audited atomically");
            Console.WriteLine("branch_lease_atomic_use");

            Assert(store.TryGetActiveBranchLease(repo, branch, now + 61) is null, "expired branch lease remained active");
            Assert(store.RecordExpiredBranchLeases(now + 61) == 1, "expired branch lease was not audited");
            Assert(store.RecordExpiredBranchLeases(now + 62) == 0, "expired branch lease audit duplicated");
            Assert(
                store.ListRecentAuditEvents().Any(entry =>
                    entry.EventType == "branch_lease_expired" &&
                    entry.Repo == repo &&
                    entry.Branch == branch &&
                    entry.CreatedAt == lease.ExpiresAt),
                "branch lease expiry audit mismatch");
            Console.WriteLine("branch_lease_expiry");

            var revokeLease = store.CreateBranchLease(repo, "feature/revoke", now + 2, 5);
            Assert(store.RevokeBranchLease(revokeLease.LeaseId, now + 3), "branch lease revocation failed");
            Assert(store.TryGetActiveBranchLease(repo, "feature/revoke", now + 4) is null, "revoked branch lease remained active");
            Console.WriteLine("branch_lease_revocation");

            store.RecordAuditEvent("self_test_event", repo, branch, "ok", "metadata only", now + 5);
            var events = store.ListRecentAuditEvents();
            Assert(events.Any(entry => entry.EventType == "self_test_event" && entry.Repo == repo && entry.Branch == branch && entry.Outcome == "ok"), "audit event roundtrip failed");
            Console.WriteLine("audit_event_roundtrip");
        }
        finally
        {
            try { Directory.Delete(root, recursive: true); } catch { }
        }
    }

    private static void AuditDayFixture()
    {
        var root = Directory.CreateTempSubdirectory("github-delivery-audit-day-");
        try
        {
            using var store = new StateStore(Path.Combine(root.FullName, "authority.db"));
            var today = DateTime.Today;
            var start = new DateTimeOffset(today).ToUnixTimeSeconds();
            var end = new DateTimeOffset(today.AddDays(1)).ToUnixTimeSeconds();
            var sample = DateTimeOffset.FromUnixTimeSeconds(start + 300).ToLocalTime();
            var now = sample.ToUnixTimeSeconds();
            Assert(ControlCenterWindow.NextOverviewUpdate(sample, Array.Empty<long>()).ToUnixTimeSeconds() == end,
                "idle dashboard did not target the next local midnight");
            Assert(ControlCenterWindow.NextOverviewUpdate(sample, new[] { now + 60, now + 121 }) == sample.AddSeconds(1),
                "next displayed minute change missed");
            Assert(ControlCenterWindow.NextOverviewUpdate(sample, new[] { now + 3, now + 60 }) == sample.AddSeconds(3),
                "next expiry missed");
            void Record(string kind, long timestamp) =>
                store.RecordAuditEvent(kind, null, null, "test", null, timestamp);

            Record("approval_denied", start - 1);
            Record("approval_granted", end);
            Assert(store.CountAuditEventsForDay(today) == (0, 0, 0), "neighboring days counted");
            Record("approval_granted", start);
            Record("branch_lease_used", start + 1);
            Record("pr_session_used", start + 2);
            Record("approval_denied", start + 3);
            Record("branch_lease_expired", start + 4);
            Record("pr_session_expired", end - 1);
            for (var i = 0; i < 50; i++) Record("grant_redeemed", start + 60 + i);
            Assert(store.ListRecentAuditEvents().Count == 50, "recent feed must stay bounded");
            Assert(store.CountAuditEventsForDay(today) == (3, 1, 2), "daily totals limited by recent feed");
        }
        finally
        {
            root.Delete(recursive: true);
        }
    }

    private static void ControlCenterSettingsFixture()
    {
        var root = Directory.CreateTempSubdirectory("github-delivery-settings-");
        try
        {
            var path = Path.Combine(root.FullName, "config.json");
            Assert(UserConfigStore.Read(path).AuthorityMode == "high-assurance" && !File.Exists(path),
                "reading defaults wrote configuration");
            File.WriteAllText(path, """{"schemaVersion":1,"authorityMode":"off"}""");
            Assert(UserConfigStore.Read(path).AuthorityMode == "off", "cannot read legacy preferences");
            const string current = """
                {"schemaVersion":2,"authorityMode":"high-assurance","ciEvidence":{"defaultMode":"remote",
                "repositories":{"octo/tools":{"mode":"local","waiver":"approved local checks"}}},"extra":42}
                """;
            File.WriteAllText(path, current);
            Assert(UserConfigStore.Read(path).AuthorityMode == "high-assurance", "cannot read CLI preferences");
            Assert(File.ReadAllText(path) == current, "reading CLI preferences changed the file");
            File.WriteAllText(path + ".lock", "held by the CLI");
            try
            {
                UserConfigStore.WriteAuthorityMode("off", path);
                throw new Exception("concurrent write ignored the config lock");
            }
            catch (InvalidOperationException error) when (error.Message == "github_delivery_config_locked") { }
            Assert(File.ReadAllText(path) == current && File.ReadAllText(path + ".lock") == "held by the CLI",
                "modified configuration or removed another writer's lock");
            File.Delete(path + ".lock");
            UserConfigStore.WriteAuthorityMode("all", path);
            Assert(!File.Exists(path + ".lock"), "config lock was not released");
            using var saved = JsonDocument.Parse(File.ReadAllText(path));
            var config = saved.RootElement;
            Assert(config.GetProperty("schemaVersion").GetInt32() == 2 &&
                config.GetProperty("authorityMode").GetString() == "all" &&
                config.GetProperty("extra").GetInt32() == 42 &&
                config.GetProperty("ciEvidence").GetProperty("repositories").GetProperty("octo/tools")
                    .GetProperty("waiver").GetString() == "approved local checks", "lost unrelated configuration");

            foreach (var invalid in new[] { "{", "[]", """{"schemaVersion":3,"authorityMode":"all"}""",
                         """{"schemaVersion":2,"authorityMode":"typo"}""" })
            {
                File.WriteAllText(path, invalid);
                try
                {
                    UserConfigStore.WriteAuthorityMode("off", path);
                    throw new Exception("invalid configuration overwritten");
                }
                catch (InvalidOperationException) { }
                Assert(File.ReadAllText(path) == invalid, "modified invalid configuration");
                Assert(!File.Exists(path + ".lock"), "failed save left a config lock behind");
            }
            Assert(UserConfigStore.ResolveEffectiveMode("off", "1", "bad") == "all", "legacy override lost precedence");
            Assert(UserConfigStore.ResolveEffectiveMode("off", null, " ALL ") == "all", "mode override ignored");
            Assert(UserConfigStore.ResolveEffectiveMode("high-assurance", null, null) == "high-assurance", "stored mode ignored");
        }
        finally
        {
            root.Delete(recursive: true);
        }
    }

    private static void PrSessionFixture()
    {
        var root = Path.Combine(Path.GetTempPath(), $"github-delivery-authority-session-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            using var store = new StateStore(Path.Combine(root, "authority.db"));
            const string repo = "Wibias/github-delivery";
            const string branch = "feature/session-test";
            var now = 1_786_150_000L;

            using var comment = JsonDocument.Parse("{\"action\":\"post_comment\",\"pr\":12}");
            Assert(!MutationClassifier.IsPrSessionEligible(comment.RootElement), "comments must not be PR-session eligible");
            using var merge = JsonDocument.Parse("{\"action\":\"merge_pr\",\"pr\":12,\"authorityBranch\":\"feature/session-test\",\"expectedBase\":\"main\",\"expectedBaseOid\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}");
            using var push = JsonDocument.Parse("{\"action\":\"push_code\",\"pr\":12,\"branch\":\"feature/session-test\"}");
            Assert(MutationClassifier.IsPrSessionEligible(merge.RootElement), "merge must be PR-session eligible");
            Assert(MutationClassifier.IsPrSessionEligible(push.RootElement), "push must be PR-session eligible");
            Assert(PrSessionScope.Resolve(new[] { merge.RootElement, push.RootElement })?.Pr == 12, "PR session scope missing");
            Assert(PrSessionScope.Resolve(new[] { merge.RootElement, push.RootElement })?.ExpectedBase == "main", "PR session base missing");
            using var otherPr = JsonDocument.Parse("{\"action\":\"merge_pr\",\"pr\":99,\"authorityBranch\":\"feature/session-test\",\"expectedBase\":\"main\",\"expectedBaseOid\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}");
            Assert(PrSessionScope.Resolve(new[] { merge.RootElement, otherPr.RootElement }) is null, "mixed PR numbers must not resolve");
            using var noPrPush = JsonDocument.Parse("{\"action\":\"push_code\",\"branch\":\"feature/session-test\"}");
            Assert(PrSessionScope.Resolve(new[] { noPrPush.RootElement }) is null, "push without pr must not start a PR session");
            using var mergeNoBase = JsonDocument.Parse("{\"action\":\"merge_pr\",\"pr\":12,\"authorityBranch\":\"feature/session-test\"}");
            Assert(PrSessionScope.Resolve(new[] { mergeNoBase.RootElement }) is null, "merge without expected base must not resolve");
            using var retargeted = JsonDocument.Parse("{\"action\":\"merge_pr\",\"pr\":12,\"authorityBranch\":\"feature/session-test\",\"expectedBase\":\"dev\",\"expectedBaseOid\":\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"}");
            Assert(PrSessionScope.Resolve(new[] { merge.RootElement, retargeted.RootElement }) is null, "mixed merge bases must not resolve");

            try
            {
                store.CreatePrSession(repo, branch, 12, now, 7);
                throw new Exception("invalid session minutes unexpectedly succeeded");
            }
            catch (AuthorityException error) when (error.Code == "pr_session_minutes_invalid") { }

            var session = store.CreatePrSession(repo, branch, 12, now, 5, "main", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
            Assert(store.TryGetActivePrSession(repo, branch, 12, now + 1)?.SessionId == session.SessionId, "PR session exact scope missing");
            Assert(store.TryGetActivePrSession(repo, branch, 13, now + 1) is null, "PR session crossed pull request scope");
            Assert(store.TryGetActivePrSession(repo, "feature/other", 12, now + 1) is null, "PR session crossed branch scope");
            Assert(store.TryGetActivePrSession("Other/repo", branch, 12, now + 1) is null, "PR session crossed repository scope");
            Console.WriteLine("pr_session_scope");

            var used = store.TryUseActivePrSession(repo, branch, 12, "main", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", now + 2, 2);
            Assert(used?.SessionId == session.SessionId, "atomic PR session use failed");
            Assert(store.TryUseActivePrSession(repo, branch, 12, "dev", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", now + 2, 1) is null, "PR session crossed merge base");
            var pushOnly = store.CreatePrSession(repo, "feature/push-only-session", 15, now + 2, 5);
            Assert(store.TryUseActivePrSession(repo, "feature/push-only-session", 15, "main", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", now + 3, 1) is null, "base-less session must not cover merge");
            Assert(store.TryUseActivePrSession(repo, "feature/push-only-session", 15, null, null, now + 3, 1)?.SessionId == pushOnly.SessionId, "push-only session use failed");
            Console.WriteLine("pr_session_base");

            Assert(store.TryGetActivePrSession(repo, branch, 12, now + 301) is null, "expired PR session remained active");
            Assert(store.RecordExpiredPrSessions(now + 301) == 1, "expired PR session was not audited");
            Assert(store.RecordExpiredPrSessions(now + 302) == 1, "expired push-only PR session was not audited");
            Assert(store.RecordExpiredPrSessions(now + 303) == 0, "expired PR session audit duplicated");
            Console.WriteLine("pr_session_expiry");

            var revoke = store.CreatePrSession(repo, "feature/revoke-session", 44, now + 2, 15);
            Assert(store.RevokePrSession(revoke.SessionId, now + 3), "PR session revocation failed");
            Assert(store.TryGetActivePrSession(repo, "feature/revoke-session", 44, now + 4) is null, "revoked PR session remained active");
            Console.WriteLine("pr_session_revocation");
        }
        finally
        {
            try { Directory.Delete(root, recursive: true); } catch { }
        }
    }

    private static void ClassifierFixture()
    {
        using var merge = JsonDocument.Parse("{\"action\":\"merge_pr\",\"mutationMode\":\"maintainer\"}");
        using var autonomousRetarget = JsonDocument.Parse("{\"action\":\"retarget_pr\",\"mutationMode\":\"autonomous\"}");
        using var autonomousIssue = JsonDocument.Parse("{\"action\":\"create_issue\",\"mutationMode\":\"autonomous\"}");
        using var autonomousPr = JsonDocument.Parse("{\"action\":\"create_pr\",\"mutationMode\":\"autonomous\"}");
        using var botThread = JsonDocument.Parse("{\"action\":\"resolve_bot_thread\",\"mutationMode\":\"review\"}");
        using var comment = JsonDocument.Parse("{\"action\":\"post_comment\",\"mutationMode\":\"review\",\"body\":\"ordinary note\"}");
        using var review = JsonDocument.Parse("{\"action\":\"post_review\",\"mutationMode\":\"review\",\"body\":\"review note\"}");
        using var dismiss = JsonDocument.Parse("{\"action\":\"dismiss_review\",\"mutationMode\":\"review\"}");
        using var botReply = JsonDocument.Parse("{\"action\":\"reply_bot_thread\",\"mutationMode\":\"review\",\"body\":\"addressed\"}");
        using var humanReply = JsonDocument.Parse("{\"action\":\"reply_human_thread\",\"mutationMode\":\"review\"}");
        Assert(MutationClassifier.RequiresWindowsHello(merge.RootElement), "merge must require Hello");
        Assert(MutationClassifier.RequiresWindowsHello(autonomousRetarget.RootElement), "autonomous retarget must require Hello");
        Assert(MutationClassifier.RequiresWindowsHello(autonomousIssue.RootElement), "autonomous issue creation must require Hello");
        Assert(MutationClassifier.RequiresWindowsHello(autonomousPr.RootElement), "autonomous PR creation must require Hello");
        Assert(MutationClassifier.RequiresWindowsHello(botThread.RootElement), "bot thread resolution must require Hello even in review mode");
        Assert(MutationClassifier.RequiresWindowsHello(comment.RootElement), "ordinary review comment must require independent Hello approval");
        Assert(MutationClassifier.RequiresWindowsHello(review.RootElement), "review publication must require independent Hello approval");
        Assert(MutationClassifier.RequiresWindowsHello(dismiss.RootElement), "review dismissal must require independent Hello approval");
        Assert(MutationClassifier.RequiresWindowsHello(botReply.RootElement), "bot reply must require independent Hello approval");
        Assert(MutationClassifier.RequiresWindowsHello(humanReply.RootElement), "human reply must require Hello");

        using var ordinaryPush = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true}
            """);
        using var restackPush = JsonDocument.Parse("""
            {"schemaVersion":1,"action":"push_code","mutationMode":"maintainer","explicitInstruction":true,"repo":"Wibias/github-delivery","remote":"origin","branch":"feature/safe","expectedRemoteTip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","originalLocalTip":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","newTip":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","forceWithLease":true,"rewriteExemption":"restack"}
            """);
        const string scope = "scope-fixture";
        var ordinarySummary = AuthorityService.BuildSummary(0, ordinaryPush.RootElement, scope);
        var restackSummary = AuthorityService.BuildSummary(0, restackPush.RootElement, scope);
        Assert(MutationClassifier.IsBranchLeaseEligible(ordinaryPush.RootElement), "ordinary push must remain branch-lease eligible");
        Assert(MutationClassifier.IsPrSessionEligible(ordinaryPush.RootElement), "ordinary push must remain PR-session eligible");
        Assert(!MutationClassifier.IsBranchLeaseEligible(restackPush.RootElement), "exempt rewrite must not reuse a branch lease");
        Assert(!MutationClassifier.IsPrSessionEligible(restackPush.RootElement), "exempt rewrite must not reuse a PR session");
        Assert(!ordinarySummary.Contains("content-changing non-fast-forward rewrite allowed", StringComparison.Ordinal), "ordinary push must not claim an exemption");
        Assert(restackSummary.Contains("content-changing non-fast-forward rewrite allowed: restack", StringComparison.Ordinal), "Hello summary must name the exemption and its effect");
        Assert(ordinarySummary != restackSummary, "exempt rewrite Hello presentation must differ from an ordinary push");
    }

    private static void BusyGateFixture()
    {
        var store = new StateStore(Path.Combine(Path.GetTempPath(), $"github-delivery-authority-busy-{Guid.NewGuid():N}", "authority.db"));
        try
        {
            var server = new AuthorityPipeServer(
                new AuthorityService(
                    store,
                    null!,
                    new ApprovalCoordinator(SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext())));
            var first = server.RunSerializedAuthorizeAsync(async () =>
            {
                await Task.Delay(50).ConfigureAwait(false);
                return "first-ok";
            });
            try
            {
                var second = server.RunSerializedAuthorizeAsync(async () => throw new Exception("must not run"));
                second.GetAwaiter().GetResult();
                throw new Exception("second concurrent authorize unexpectedly succeeded");
            }
            catch (AuthorityException error) when (error.Code == "authority_host_busy")
            {
            }
            var result = first.GetAwaiter().GetResult();
            Assert((string)result == "first-ok", "serialized authorize result mismatch");
        }
        finally
        {
            store.Dispose();
        }
    }

    private static void HelloFailureFixture()
    {
        Assert(HelloVerifier.DescribeFailure(UserConsentVerificationResult.Verified) is null, "verified Hello result must not have a failure message");
        Assert(
            HelloVerifier.DescribeFailure(UserConsentVerificationResult.NotConfiguredForUser)?.Contains("not configured", StringComparison.OrdinalIgnoreCase) == true,
            "unconfigured Hello result must explain the configuration problem");
        Assert(
            HelloVerifier.DescribeFailure(UserConsentVerificationResult.DeviceNotPresent)?.Contains("PIN", StringComparison.OrdinalIgnoreCase) == true,
            "missing-verifier failure must explain that a Windows Hello PIN is sufficient");
        Assert(
            HelloVerifier.DescribeFailure(UserConsentVerificationResult.Canceled)?.Contains("cancel", StringComparison.OrdinalIgnoreCase) == true,
            "canceled Hello result must explain the cancellation");
    }

    private static void HelloReadinessFixture()
    {
        var configured = HelloVerifier.DescribeAvailability(UserConsentVerifierAvailability.NotConfiguredForUser);
        Assert(!configured.Available, "unconfigured Hello must not be ready");
        Assert(configured.CanOpenSignInOptions, "unconfigured Hello must offer sign-in settings");
        Assert(configured.Message.Contains("PIN", StringComparison.OrdinalIgnoreCase), "setup guidance must say a PIN is sufficient");

        var absent = HelloVerifier.DescribeAvailability(UserConsentVerifierAvailability.DeviceNotPresent);
        Assert(!absent.Available, "missing verifier must not be ready");
        Assert(absent.CanOpenSignInOptions, "missing verifier must offer sign-in settings");
        Assert(absent.Message.Contains("PIN", StringComparison.OrdinalIgnoreCase), "missing-verifier guidance must mention PIN");

        var available = HelloVerifier.DescribeAvailability(UserConsentVerifierAvailability.Available);
        Assert(available.Available, "available Hello must be ready");
    }

    private static void SetupRoutingFixture()
    {
        Assert(AuthorityHostContext.ShouldShowSetup(false, 0), "empty allowlist must trigger first-run setup");
        Assert(AuthorityHostContext.ShouldShowSetup(true, 1), "--setup must force setup");
        Assert(!AuthorityHostContext.ShouldShowSetup(false, 1), "configured host must not force setup");
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }
}
