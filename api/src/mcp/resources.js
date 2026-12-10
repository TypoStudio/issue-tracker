// MCP Resources — issue-tracker:// URI scheme.
// issue-tracker://issue/<CODE>
// issue-tracker://project/<PREFIX>
// issue-tracker://doc/<CODE>
// issue-tracker://space/<org|projectId>

function listResourceTemplates() {
  return [
    {
      uriTemplate: "issue-tracker://issue/{code}",
      name: "이슈",
      description: "이슈 코드(예: FON-123)로 본문/코멘트/링크 조회",
      mimeType: "application/json",
    },
    {
      uriTemplate: "issue-tracker://project/{prefix}",
      name: "프로젝트",
      description: "프로젝트 prefix로 메타 + 이슈 목록 요약",
      mimeType: "application/json",
    },
    {
      uriTemplate: "issue-tracker://doc/{code}",
      name: "문서",
      description: "문서코드(예: DEV-1, ORG-3)로 문서 본문 + 댓글 조회",
      mimeType: "application/json",
    },
    {
      uriTemplate: "issue-tracker://space/{spaceId}",
      name: "프로젝트 문서",
      description: "조직 문서('org') 또는 프로젝트(projectId)의 문서 목록 (메타만)",
      mimeType: "application/json",
    },
  ];
}

async function listResources() {
  return [];
}

function parseUri(uri) {
  const m = String(uri).match(/^issue-tracker:\/\/(issue|project|doc|space)\/(.+)$/);
  if (!m) return null;
  return { kind: m[1], id: decodeURIComponent(m[2]) };
}

async function readResource(client, uri) {
  const parsed = parseUri(uri);
  if (!parsed) {
    return { contents: [{ uri, mimeType: "text/plain", text: `잘못된 URI: ${uri}` }] };
  }

  if (parsed.kind === "issue") {
    const issue = await client.get(`/api/issues/${encodeURIComponent(parsed.id)}`);
    if (!issue) {
      return { contents: [{ uri, mimeType: "text/plain", text: `이슈 ${parsed.id} 없음` }] };
    }
    const full = await client.get(`/api/manage/issues/${issue.projectId}/${issue.id}`);
    return {
      contents: [{
        uri, mimeType: "application/json",
        text: JSON.stringify(full, null, 2),
      }],
    };
  }

  if (parsed.kind === "project") {
    const proj = await client.get(`/api/projects/${encodeURIComponent(parsed.id)}`);
    if (!proj) {
      return { contents: [{ uri, mimeType: "text/plain", text: `프로젝트 prefix=${parsed.id} 없음` }] };
    }
    const issues = await client.get(`/api/manage/issues/project/${proj.id}?pageSize=20`);
    return {
      contents: [{
        uri, mimeType: "application/json",
        text: JSON.stringify({ project: proj, recentIssues: issues }, null, 2),
      }],
    };
  }

  if (parsed.kind === "doc") {
    const doc = await client.get(`/api/documents/code/${encodeURIComponent(parsed.id)}`);
    if (!doc) {
      return { contents: [{ uri, mimeType: "text/plain", text: `문서 ${parsed.id} 없음` }] };
    }
    // Comments are part of the doc's context; a failure there must not hide the body.
    const comments = await client
      .get(`/api/documents/docs/${encodeURIComponent(doc.spaceId)}/${encodeURIComponent(doc.id)}/comments`)
      .catch(() => []);
    return {
      contents: [{
        uri, mimeType: "application/json",
        text: JSON.stringify({ doc, comments }, null, 2),
      }],
    };
  }

  if (parsed.kind === "space") {
    const docs = await client.get(`/api/documents/docs?spaceId=${encodeURIComponent(parsed.id)}`);
    return {
      contents: [{
        uri, mimeType: "application/json",
        text: JSON.stringify({ spaceId: parsed.id, docs }, null, 2),
      }],
    };
  }

  return { contents: [{ uri, mimeType: "text/plain", text: `지원하지 않는 kind: ${parsed.kind}` }] };
}

module.exports = { listResourceTemplates, listResources, readResource };
