export const mcpIntegrations = {
  exa: { name: 'Exa', description: 'Search the web and retrieve page content.', url: 'https://mcp.exa.ai/mcp' },
  context7: { name: 'Context7', description: 'Look up current library documentation and code examples.', url: 'https://mcp.context7.com/mcp' },
  github: { name: 'GitHub', description: 'Explore repositories, issues, pull requests and workflows.', url: 'https://api.githubcopilot.com/mcp/' },
} as const

export type McpIntegrationId = keyof typeof mcpIntegrations
