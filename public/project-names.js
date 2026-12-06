// The name a project is known by. A workspace is a repo, and the repo is named after its origin
// (github.com/owner/repo); the owner gives a few of them a friendlier name. One home for that list, so the
// dashboard and the server say the same thing about the same project.
export const PROJECT_ALIAS = { 'virtualpytest-internal': 'virtualpytest' };
export const projectName = (p) => PROJECT_ALIAS[String(p || '')] || String(p || '');

// The project a session works in, under the name the map knows it by. A session says `project` or `repo`, and
// the map keys its cache by the aliased name: the live layer has to ask the same way, or the sessions of an
// aliased project never reach that project's map.
export const sessionProject = (st) => projectName(st?.project || st?.repo);
