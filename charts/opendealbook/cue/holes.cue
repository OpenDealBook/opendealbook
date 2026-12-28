package opendealbook

// The complete, closed set of Helm template holes this chart is allowed to
// emit into templates/workloads.yaml. `make validate` scans the rendered file
// and fails if it finds any `{{ ... }}` not in this set. Everything else is
// baked at generate time from fixture.cue.
//
// Allowed holes:
//   {{ .Values.web.replicaCount }}
//   {{ .Values.workers.replicaCount }}
//   {{ .Values.workersBulk.replicaCount }}
//   {{ .Values.image.repository }}
//   {{ .Values.image.tag }}
//   {{ .Values.workerImage.repository }}
//   {{ .Values.workerImage.tag }}
//   {{ .Values.marketing.enabled }}      (public|internal instance toggle)
//   {{ .Values.billing.enabled }}        (self-hosted install with no billing)
//   {{ include "opendealbook.fullname" . }}
//   {{ include "opendealbook.serviceAccountName" . }}
//   {{ .Release.Namespace }}
//   {{- include "opendealbook.labels" . | nindent N }}
//   {{- include "opendealbook.selectorLabels" . | nindent N }}
//   {{- include "opendealbook.imagePullSecrets" . | nindent N }}
//
// generate.cue plants sentinels in the structured objects and swaps them for
// these holes after marshaling, so the objects still vet as concrete data.

#holes: {
	// int sentinels (unquoted in YAML -> Helm substitutes an int)
	replicasWeb:         424201
	replicasWorkers:     424202
	replicasWorkersBulk: 424203

	// bare-string sentinels (marshal unquoted)
	image:          "0.0.0-ODBIMAGE"
	workerImage:    "0.0.0-ODBWORKERIMAGE"
	fullname:       "ODBFULLNAME"
	namespace:      "ODBNAMESPACE"
	serviceAccount: "ODBSERVICEACCOUNT"

	// marketing toggle sentinel: the token is wrapped in quotes on swap so the
	// rendered env value is a quoted string ("true"/"false"), not a YAML bool.
	marketing: "ODBMARKETING"
	billing:   "ODBBILLING"

	// map-key sentinels for the label includes
	labels:   "ODBLABELS"
	selector: "ODBSELECTOR"

	// list-item sentinel for the pull secret include
	pullSecrets: "ODBPULLSECRETS"

	tokens: {
		"424201":               "{{ .Values.web.replicaCount }}"
		"424202":               "{{ .Values.workers.replicaCount }}"
		"424203":               "{{ .Values.workersBulk.replicaCount }}"
		"0.0.0-ODBIMAGE":       "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
		"0.0.0-ODBWORKERIMAGE": "{{ .Values.workerImage.repository }}:{{ .Values.workerImage.tag }}"
		"ODBFULLNAME":          "{{ include \"opendealbook.fullname\" . }}"
		"ODBNAMESPACE":         "{{ .Release.Namespace }}"
		"ODBSERVICEACCOUNT":    "{{ include \"opendealbook.serviceAccountName\" . }}"
		"ODBMARKETING":         "\"{{ .Values.marketing.enabled }}\""
		"ODBBILLING":           "\"{{ .Values.billing.enabled }}\""
	}
}
