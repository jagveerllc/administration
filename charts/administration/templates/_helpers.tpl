{{- define "administration.pod" -}}
automountServiceAccountToken: false
securityContext:
  runAsNonRoot: true
  runAsUser: 1654
  runAsGroup: 1654
  fsGroup: 1654
  seccompProfile:
    type: RuntimeDefault
containers:
  - name: administration
    image: {{ required "Set image to your built Administration image" .values.image | quote }}
    {{- if .migrate }}
    args: ["migrate"]
    {{- else }}
    ports:
      - name: http
        containerPort: 8080
    readinessProbe:
      httpGet: { path: /health/ready, port: http }
    livenessProbe:
      httpGet: { path: /health/live, port: http }
    {{- end }}
    securityContext:
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: true
      capabilities:
        drop: ["ALL"]
    resources:
      {{- toYaml .values.resources | nindent 6 }}
    env:
      - name: ADMINISTRATION_SURFACE
        value: {{ if .public }}support{{ else }}operator{{ end }}
      - name: ADMINISTRATION_CONFIG
        value: /config/registration.json
    volumeMounts:
      - { name: registration, mountPath: /config, readOnly: true }
      - { name: tmp, mountPath: /tmp }
volumes:
  - name: registration
    secret:
      secretName: {{ .secret | quote }}
      defaultMode: 0440
      items:
        - { key: registration.json, path: registration.json }
  - name: tmp
    emptyDir: { sizeLimit: 64Mi }
{{- end }}
