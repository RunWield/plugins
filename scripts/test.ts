import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildPackage, checkPackage, type Release } from "./package.ts";
import { assertForwardRelease, checkoutReleaseSource } from "./sync.ts";

const root = resolve(import.meta.dirname, "..");
await checkPackage(root);
const release: Release = JSON.parse(await readFile(join(root, "release.json"), "utf8"));
assertForwardRelease(release, release);
assert.throws(() => assertForwardRelease(release, { ...release, commit: "f".repeat(40) }), /tag moved/);
assert.throws(() => assertForwardRelease(release, { ...release, tag: "v0.0.0" }), /older/);
assertForwardRelease(release, { ...release, tag: "v999.0.0" });

const temporary = await mkdtemp(join(tmpdir(), "runwield-plugin-tests-"));
try {
    for (const layout of ["current", "historical"] as const) {
        const upstream = join(temporary, layout, "upstream");
        const source = join(temporary, layout, "source");
        const output = join(temporary, layout, "output");
        const relativePluginPath = (host: string) =>
            layout === "current" ? join("plugins", host) : join("src/attached", host, "plugin");
        await mkdir(upstream, { recursive: true });
        for (const path of [".agents", ".claude-plugin", "LICENSE"]) {
            await cp(join(root, path), join(upstream, path), { recursive: true });
        }
        for (const host of ["codex", "claude"]) {
            await cp(join(root, "plugins", host), join(upstream, relativePluginPath(host)), { recursive: true });
        }
        // Exercise actual old-name migration, including nested skill references.
        const manifestPath = join(upstream, relativePluginPath("codex"), ".codex-plugin/plugin.json");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        manifest.name = "runwield";
        delete manifest.interface.websiteURL;
        await writeFile(manifestPath, JSON.stringify(manifest));
        const example = join(upstream, relativePluginPath("codex"), "skills/run/example.md");
        await writeFile(
            example,
            "Use $runwield:run, $connect:run, /runwield:request, /connect:request; keep the RunWield brand and runwield MCP server name.\n",
        );
        const git = (...args: string[]) => execFileSync("git", ["-C", upstream, ...args], { stdio: "pipe" });
        git("init", "--quiet");
        git("add", ".");
        git("-c", "user.name=Release Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "Fixture");
        git("tag", release.tag);
        checkoutReleaseSource(`file://${upstream}`, release.tag, source);
        await buildPackage(source, output, release);
        assert.equal(
            await readFile(join(output, "plugins/codex/skills/run/example.md"), "utf8"),
            "Use $wld:run, $wld:run, /wld:request, /wld:request; keep the RunWield brand and runwield MCP server name.\n",
        );
        const packaged = JSON.parse(await readFile(join(output, "plugins/codex/.codex-plugin/plugin.json"), "utf8"));
        assert.equal(packaged.interface.websiteURL, "https://runwield.dev/downloads");
        assert.equal(packaged.version, manifest.version, "Adapter version must not be changed by distribution");
        for (const host of ["codex", "claude"]) {
            assert.equal(
                await readFile(join(output, "plugins", host, ".mcp.json"), "utf8"),
                await readFile(join(root, "plugins", host, ".mcp.json"), "utf8"),
            );
        }
        await assert.rejects(
            buildPackage(source, join(source, "prerelease"), { ...release, tag: "v1.0.0-rc.1" }),
            /stable/,
        );
        await writeFile(join(output, "plugins/codex/unexpected.txt"), "untracked package content");
        await assert.rejects(checkPackage(output), /release hashes/);
        await rm(join(output, "plugins/codex/unexpected.txt"));
        const packagedExample = join(source, relativePluginPath("codex"), "skills/run/example.md");
        await writeFile(packagedExample, "[Missing instructions](missing.md)\n");
        await assert.rejects(buildPackage(source, join(source, "broken"), release), /ENOENT/);
        if (layout === "historical") {
            await cp(join(root, "plugins/codex"), join(source, "plugins/codex"), { recursive: true });
            await assert.rejects(buildPackage(source, join(source, "mixed"), release), /plugins[\\/]claude/);
        }
    }
    // Verify optional Antigravity export preserves name: "runwield", mcp_config.json, links, and hashes.
    {
        const upstream = join(temporary, "antigravity", "upstream");
        const source = join(temporary, "antigravity", "source");
        const output = join(temporary, "antigravity", "output");
        await mkdir(upstream, { recursive: true });
        for (const path of [".agents", ".claude-plugin", "LICENSE"]) {
            await cp(join(root, path), join(upstream, path), { recursive: true });
        }
        for (const host of ["codex", "claude"]) {
            await cp(join(root, "plugins", host), join(upstream, "plugins", host), { recursive: true });
        }
        const agyDir = join(upstream, "plugins/antigravity");
        await mkdir(join(agyDir, "skills/wld"), { recursive: true });
        await writeFile(join(agyDir, "plugin.json"), JSON.stringify({ name: "runwield", version: "0.1.0" }));
        const mcpConfig = JSON.stringify({ mcpServers: { connect: { command: "wld" } } });
        await writeFile(join(agyDir, "mcp_config.json"), mcpConfig);
        await writeFile(join(agyDir, "skills/wld/SKILL.md"), "---\nname: wld\n---\n[Ref](ref.md)\n");
        await writeFile(join(agyDir, "skills/wld/ref.md"), "ok\n");
        const git = (...args: string[]) => execFileSync("git", ["-C", upstream, ...args], { stdio: "pipe" });
        git("init", "--quiet");
        git("add", ".");
        git("-c", "user.name=Release Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "Fixture");
        git("tag", release.tag);
        checkoutReleaseSource(`file://${upstream}`, release.tag, source);
        await buildPackage(source, output, release);
        const packaged = JSON.parse(await readFile(join(output, "plugins/antigravity/plugin.json"), "utf8"));
        assert.equal(packaged.name, "runwield");
        assert.equal(await readFile(join(output, "plugins/antigravity/mcp_config.json"), "utf8"), mcpConfig);
        await writeFile(join(output, "plugins/antigravity/unexpected.txt"), "extra");
        await assert.rejects(checkPackage(output), /release hashes/);
        await rm(join(output, "plugins/antigravity/unexpected.txt"));
        await writeFile(join(source, "plugins/antigravity/skills/wld/SKILL.md"), "[Missing](missing.md)\n");
        await assert.rejects(buildPackage(source, join(source, "broken-agy"), release), /ENOENT/);
    }
    console.log(
        "Passed: sparse sync for both Core layouts, optional Antigravity packaging, partial layout rejection, package integrity, namespace migration, MCP/version preservation, missing links, prereleases, rollback, and moved-tag checks.",
    );
} finally {
    await rm(temporary, { recursive: true, force: true });
}
