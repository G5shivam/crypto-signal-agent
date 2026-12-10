output "ecr_repository_url" {
  description = "ECR repository URL — use this in docker push"
  value       = aws_ecr_repository.app.repository_url
}

output "ecr_repository_name" {
  description = "ECR repository name"
  value       = aws_ecr_repository.app.name
}

output "ecs_cluster_name" {
  description = "ECS cluster name — set as ECS_CLUSTER GitHub variable"
  value       = aws_ecs_cluster.main.name
}

output "ecs_service_name" {
  description = "ECS service name — set as ECS_SERVICE GitHub variable"
  value       = aws_ecs_service.app.name
}

output "ecs_task_definition_family" {
  description = "ECS task definition family — set as ECS_TASK_FAMILY GitHub variable"
  value       = aws_ecs_task_definition.app.family
}

output "container_name" {
  description = "Container name inside the task definition — set as CONTAINER_NAME GitHub variable"
  value       = var.project_name
}

output "cloudwatch_log_group" {
  description = "CloudWatch log group for ECS container logs"
  value       = aws_cloudwatch_log_group.app.name
}

output "app_url" {
  description = "Application URL — accessible immediately after ECS service stabilises"
  value       = "http://${aws_lb.main.dns_name}"
}
