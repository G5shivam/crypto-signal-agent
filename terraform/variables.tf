variable "aws_region" {
  description = "AWS region to deploy all resources"
  type        = string
  default     = "us-east-1"
}

variable "project_name" {
  description = "Project name — used for resource naming and tagging"
  type        = string
  default     = "crypto-agent"
}

variable "environment" {
  description = "Deployment environment (production, staging, etc.)"
  type        = string
  default     = "production"
}

variable "app_port" {
  description = "Port the Express server listens on inside the container"
  type        = number
  default     = 3001
}

variable "container_cpu" {
  description = "Fargate CPU units (256 | 512 | 1024 | 2048 | 4096)"
  type        = number
  default     = 512
}

variable "container_memory" {
  description = "Fargate memory in MiB (must be compatible with container_cpu)"
  type        = number
  default     = 1024
}

variable "task_desired_count" {
  description = "Number of running ECS task instances"
  type        = number
  default     = 1
}

variable "anthropic_api_key" {
  description = <<-EOT
    Anthropic API key for AI signal generation.
    Set via environment variable to avoid committing secrets:
      export TF_VAR_anthropic_api_key="sk-ant-..."
    If left empty, the rule-based TA engine is used instead.
  EOT
  type        = string
  sensitive   = true
  default     = ""
}
