package opendealbook

// Minimal typed Kubernetes schemas.
//
// The doc's method unifies workloads against the official upstream types
// (apps.#Deployment, core.#Service). Those modules are not published on
// registry.cue.works under any of the paths tried (k8s.io/api/apps/v1,
// k8s.io/api, cue.dev/x/...), and the k8-infra platform itself hand-writes
// its k8s structs in libs/k8s rather than importing upstream. These schemas
// follow that same convention: typed on the fields this chart sets, open
// (...) elsewhere so a field addition fails vet only when mistyped.

#ObjectMeta: {
	name:         string
	namespace?:   string
	labels?:      {[string]: string}
	annotations?: {[string]: string}
	...
}

#EnvVar: {
	name:   string
	value?: string
	...
}

#EnvFromSource: {
	secretRef?:    {name: string, ...}
	configMapRef?: {name: string, ...}
	...
}

#ContainerPort: {
	name?:         string
	containerPort: int & >0 & <65536
	protocol?:     "TCP" | "UDP" | "SCTP"
	...
}

#Probe: {
	httpGet?: {
		path: string
		port: int | string
		...
	}
	initialDelaySeconds?: int & >=0
	periodSeconds?:       int & >0
	timeoutSeconds?:      int & >0
	failureThreshold?:    int & >0
	...
}

#ResourceRequirements: {
	requests?: {[string]: string}
	limits?: {[string]: string}
	...
}

#Container: {
	name:            string
	image:           string
	imagePullPolicy: "Always" | "IfNotPresent" | "Never"
	command?: [...string]
	args?: [...string]
	ports?: [...#ContainerPort]
	env?: [...#EnvVar]
	envFrom?: [...#EnvFromSource]
	resources?:      #ResourceRequirements
	livenessProbe?:  #Probe
	readinessProbe?: #Probe
	securityContext?: {...}
	...
}

#PodSpec: {
	serviceAccountName?: string
	securityContext?: {...}
	containers: [...#Container]
	nodeSelector?: {[string]: string}
	tolerations?: [...]
	affinity?: {...}
	imagePullSecrets?: [...{name: string}]
	...
}

#Deployment: {
	apiVersion: "apps/v1"
	kind:       "Deployment"
	metadata:   #ObjectMeta
	spec: {
		replicas: int
		selector: matchLabels: {[string]: string}
		template: {
			metadata: {
				labels: {[string]: string}
				annotations?: {[string]: string}
			}
			spec: #PodSpec
		}
		...
	}
}

#Job: {
	apiVersion: "batch/v1"
	kind:       "Job"
	metadata:   #ObjectMeta
	spec: {
		template: spec: #PodSpec & {restartPolicy: "OnFailure"}
	} | {
		backoffLimit!:          0
		activeDeadlineSeconds!: 600
		template: spec: #PodSpec & {restartPolicy: "Never"}
	}
}

#ServiceAccount: {
	apiVersion: "v1"
	kind:       "ServiceAccount"
	metadata:   #ObjectMeta
	...
}

#ServicePort: {
	name?:       string
	port:        int & >0 & <65536
	targetPort:  int | string
	protocol?:   "TCP" | "UDP" | "SCTP"
	...
}

#Service: {
	apiVersion: "v1"
	kind:       "Service"
	metadata:   #ObjectMeta
	spec: {
		type?:    string
		selector: {[string]: string}
		ports: [...#ServicePort]
		...
	}
}

#IngressBackend: {
	service: {
		name: string
		port: {number?: int, name?: string, ...}
	}
	...
}

#Ingress: {
	apiVersion: "networking.k8s.io/v1"
	kind:       "Ingress"
	metadata:   #ObjectMeta
	spec: {
		ingressClassName?: string
		tls?: [...{hosts: [...string], secretName: string, ...}]
		rules: [...{
			host?: string
			http: paths: [...{
				path:     string
				pathType: "Prefix" | "Exact" | "ImplementationSpecific"
				backend:  #IngressBackend
			}]
		}]
		...
	}
}

#HTTPRoute: {
	apiVersion: "gateway.networking.k8s.io/v1"
	kind:       "HTTPRoute"
	metadata:   #ObjectMeta
	spec: {
		parentRefs: [...{name: string, namespace?: string, sectionName?: string, ...}]
		hostnames?: [...string]
		rules: [...{
			backendRefs: [...{name: string, port?: int, ...}]
			...
		}]
		...
	}
}
