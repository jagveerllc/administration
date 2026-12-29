{{/* What is this chart's own in the shared templates (_common.tpl says what each is for). */}}

{{/* The Secret's keys depend on the providers and queues: "administration.own.env" has them. */}}
{{- define "administration.own.secretKeys" }}{{ end }}
{{- define "administration.own.routes" }}{{ end }}

{{/* Nothing as variables: the lists of these settings are easier to read in the file. */}}
{{- define "administration.settings.env" }}{{ end }}

{{/* Both surfaces read the same file. The public one takes the queues' names from it, and drops reviewers and addresses. */}}
{{- define "administration.own.settings" -}}
{{- $db := .Values.externalDatabase }}
Administration: {{- toYaml .Values.config.administration | nindent 2 }}
Support: {{- toYaml .Values.config.support | nindent 2 }}
ForwardedHeaders: {{- toYaml .Values.config.forwardedHeaders | nindent 2 }}
{{- /* The migration Job reads the file too, and gives these logins their rights. */}}
{{- if or $db.console.username $db.support.username }}
DatabaseAccess:
  Console: {{ $db.console.username | quote }}
  Support: {{ $db.support.username | quote }}
{{- end }}
{{- end }}

{{/*
The chart's values for one server, with the server's own database login in place of the migration's.
Usage: include "administration.own.values" (dict "root" $ "server" "console" or "support") | fromYaml
*/}}
{{- define "administration.own.values" -}}
{{- $values := deepCopy .root.Values }}
{{- $db := $values.externalDatabase }}
{{- with index $db .server }}
{{- if .username }}
{{- $_ := mergeOverwrite $db . (dict "existingSecret" ($db.existingSecret | default $values.secrets.existingSecret)) }}
{{- end }}
{{- end }}
{{- toYaml $values }}
{{- end }}

{{/* Which of the two servers this is, and its own secrets. */}}
{{- define "administration.own.env" -}}
{{- $config := .root.Values.config }}
{{- $support := $config.support }}
- name: ADMINISTRATION_SURFACE
  value: {{ eq .role "support" | ternary "support" "operator" }}
- name: ADMINISTRATION_STAGED
  value: {{ $config.staged | quote }}
{{- range include "administration.secrets" (dict "root" .root "role" .role) | fromYamlArray }}
- name: {{ .setting }}
  {{- include "administration.secretKeyRef" (dict "name" $.secretName "key" .key "optional" (not .needed)) | nindent 2 }}
{{- end }}
{{- end }}

{{/*
The keys that a surface reads from secrets.existingSecret, a YAML list of { key, setting, needed }.
Usage: include "administration.secrets" (dict "root" $ "role" "api" or "support")
*/}}
{{- define "administration.secrets" -}}
{{- $config := .root.Values.config }}
{{- $support := $config.support }}
{{- if eq .role "support" }}
{{- if $support.ownership }}
- { key: support-ownership-key, setting: Support__Ownership__OwnerKey, needed: true }
{{- end }}
{{- else }}
{{- range $i, $provider := $config.administration.providers }}
- { key: {{ $provider.id }}-signing-key, setting: Administration__Providers__{{ $i }}__SigningKey, needed: true }
{{- end }}
{{- if $support.enabled }}
{{- range $i, $queue := $support.queues }}
- { key: {{ $queue.id }}-support-key, setting: Support__Queues__{{ $i }}__ServiceKey, needed: {{ not (empty $queue.itemKinds) }} }
{{- range $j, $receipt := $queue.receipts }}
- { key: {{ $queue.id }}-{{ $receipt.processor }}-receipt-key, setting: Support__Queues__{{ $i }}__Receipts__{{ $j }}__Key, needed: true }
{{- end }}
{{- end }}
{{- if $support.review }}
- { key: support-reviewer-key, setting: Support__Review__ReviewerKey, needed: true }
{{- end }}
{{- if $support.dispatchUrl }}
- { key: support-dispatch-key, setting: Support__DispatchKey, needed: true }
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{/* The port for the products' servers and the readiness probe. */}}
{{- define "administration.internalPort" -}}
- { name: internal, containerPort: 8081, protocol: TCP }
{{- end }}

{{/* Each entrance for people: a YAML list of { component, hosts }. */}}
{{- define "administration.entrances" -}}
{{- $hosts := .Values.ingress.enabled | ternary .Values.ingress.hosts .Values.httpRoute.hostnames }}
{{- with $hosts }}
- component: backend
  hosts: {{ toJson . }}
{{- end }}
{{- if and .Values.support.enabled .Values.support.hostnames }}
- component: support
  hosts: {{ toJson .Values.support.hostnames }}
{{- end }}
{{- end }}
