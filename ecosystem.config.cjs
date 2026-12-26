module.exports = {
  apps: [
    {
      name: 'nordvard',
      script: 'node',
      args: '--experimental-strip-types server.ts',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      min_uptime: '10s',
      max_restarts: 50,
      restart_delay: 2000,
      exp_backoff_restart_delay: 100,
      max_memory_restart: '512M',
      kill_timeout: 5000,
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
      },
    },
  ],
};
