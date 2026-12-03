// Topic builders for the collaborative Hydra live-coding session - wire protocol
// shared with wordverse-r3f-player (protocol modules live once there under
// src/lib/control/, see WordVerse/admin/REMOTE-CONTROL-SPEC.md section 3: this copy
// must stay byte-compatible). Topic shapes are fixed by the broker ACL
// (scripts/aedes-token-auth.js): dash-based wordverse-hydra-doc-<sceneId>-<modelUuid>
// and wordverse-hydra-apply-<sceneId>.

export function hydraDocTopicForModel( vrPostId, modelUuid ) {
	return `wordverse-hydra-doc-${ vrPostId }-${ modelUuid }`;
}

export function hydraApplyTopicForScene( vrPostId ) {
	return `wordverse-hydra-apply-${ vrPostId }`;
}
