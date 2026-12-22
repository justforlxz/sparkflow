# 部署到 Kubernetes

本仓库只负责代码与镜像；**k8s 清单的权威版本不在本仓库**，在 homelab 仓库 `homenas` 的
`k8s/sparkflow/`（`base/` + `overlays/prod/`，与 `k8s/n8n/`、`k8s/openviking/` 同一种结构）。
本文档写部署契约与步骤，不复制整套 yaml。

## 1. 集群前置

| 前置 | 说明 |
| --- | --- |
| 节点标签 | 工作负载带 `topology.kubernetes.io/zone=home` 亲和，只在 `home` 区的节点上跑 |
| 数据卷 | storageClass `appdata`（`kubernetes.io/no-provisioner`，Retain）：PV 是静态的 hostPath `/mnt/nvme/appdata/sparkflow`，**目录要先在节点上建好**，否则 PVC 绑不上 |
| 入口 | traefik ingress + `cert-manager.io/cluster-issuer: letsencrypt-prod`，主机名 `sparkflow.mkacg.com`，证书密钥 `sparkflow-tls`；另有一条可选的 `cloudflare-tunnel` ingress |
| 镜像 | `ghcr.io/justforlxz/sparkflow`，由 `.github/workflows/image.yml` 构建（见第 4 节） |

数据目录一次建好（库、图、备份都在同一个卷里）：

```bash
mkdir -p /mnt/nvme/appdata/sparkflow/{db,uploads}
```

## 2. 部署步骤

```bash
cd <homenas>/k8s/sparkflow

# 1) 填密钥。base/secret.yaml 不进 git（与 n8n / magpie 的惯例一致），里面是真实值：
#    AUTH_SECRET：至少 32 个字符，openssl rand -base64 48 生成；换掉会让所有登录会话失效。
#    DATABASE_URL：口令段要与 base/configmap.yaml 里 db 的 POSTGRES_<口令> 一致。
$EDITOR base/secret.yaml

# 2) 渲染出来先看一眼，再应用（namespace、PVC/PV 都由清单创建）
kubectl kustomize overlays/prod | less
kubectl apply -k overlays/prod

# 3) 首次启动会先跑 prisma migrate deploy 再起服务，迁移期间 Pod 不会 Ready
kubectl -n sparkflow rollout status deploy/sparkflow --timeout=600s
kubectl -n sparkflow logs deploy/sparkflow --tail=40
```

首次访问 `https://sparkflow.mkacg.com` 会被引导到 `/login` 注册第一个账号，之后注册入口自动关闭。

升级与回滚都是换镜像标签再 `kubectl apply -k`：容器启动即 `prisma migrate deploy`，失败则不启动
（迁移必须向前兼容，见 `docs/development.md` 第 3 节）。

## 3. 环境变量

"这台机器怎么跑"进环境变量，业务配置（网关、Agent、功能开关）都在数据库里。字段定义见
`src/lib/env.ts`。

| 变量 | 来源 | 值 / 说明 |
| --- | --- | --- |
| `DATABASE_URL` | `base/secret.yaml` | 必填；`postgresql://sparkflow:<口令>@db:5432/sparkflow` |
| `AUTH_SECRET` | `base/secret.yaml` | 必填，至少 32 个字符（`openssl rand -base64 48`） |
| `UPLOAD_DIR` | `base/configmap.yaml`（`env`） | `/data/uploads`，挂同一个 PVC 的 `uploads/` 子目录 |
| `MAX_UPLOAD_BYTES` | `base/configmap.yaml`（`env`） | 单张图片上限，默认 `10485760` |
| `GENERATION_ADAPTER` | `base/configmap.yaml`（`env`） | `real` 走真实模型；`mock` 只用于自动化验收 |
| `TRUST_PROXY` | `base/configmap.yaml`（`env`） | 前面有 traefik 时为 `true`，登录限速按 `x-forwarded-for` 首段取来源 |
| `NODE_ENV` / `TZ` | `base/configmap.yaml`（`env`） | `production` / `Asia/Shanghai` |
| `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_<口令>` | `base/configmap.yaml`（`db`） | 库名、账号、口令；db StatefulSet 与 pg-dump CronJob 共用 |

口令现在与库名同值，这是 `homenas` 里多数服务（axonhub、openviking）的既有做法，库只在命名空间内
可达。要换成别的口令，就同时改 `base/configmap.yaml` 的 `POSTGRES_<口令>` 与 `base/secret.yaml` 的
`DATABASE_URL`，两处必须一致。

## 4. 镜像与 GHCR 私有包

`.github/workflows/image.yml` 在 `main` 上推 `:latest` 与 `:sha-<7 位短 SHA>`，推 `v*` 标签时另推
semver 标签，PR 上只构建不推送。平台固定 `linux/amd64`（集群节点是 amd64）。

**GHCR 包默认是 private**，集群拉不到镜像。两条路，选一条：

**A. 把包设成 public（推荐）**：GitHub → 个人 Packages → `sparkflow` → Package settings →
Change visibility → Public。清单不用改，`kubectl apply -k` 直接能拉。

**B. 建 imagePullSecret**（包必须保持私有时）：

```bash
kubectl -n sparkflow create secret docker-registry ghcr-pull \
  --docker-server=ghcr.io \
  --docker-username=<GitHub 用户名> \
  --docker-password=<PAT，勾 read:packages>
```

然后在 `base/sparkflow.yaml` 的 Deployment 里补一段（`spec.template.spec` 下）：

```yaml
    spec:
      imagePullSecrets:
        - name: ghcr-pull
```

`homenas` 里 firecrawl 的服务就是按这条路挂的。用 path A 时不要留这段，否则引用了不存在的 secret
会让 Pod 拉不到镜像。

## 5. 单副本与探针（不能改成多副本）

清单里是 `replicas: 1` + `strategy.type: Recreate`，原因不是省资源：

- 后台生成任务跑在应用**进程内** worker 里（ADR 0002），多副本会让同一条任务被两个进程消费；
- 原图与生成图落**本地卷**，多副本会一边写一边读不到、重试时互相删文件；
- 容器启动先跑 `prisma migrate deploy`，多副本会**同时迁移**同一个库。

滚动更新（默认 `RollingUpdate`）会先起新 Pod 再停旧 Pod，等于短暂多副本，所以必须 `Recreate`：
先停旧的再起新的，代价是升级期间几秒到一次迁移时长不可用。因此也不加 HPA、PDB、多副本。

三类探针都打 `GET /api/health`（数据库可达 + 结构版本，见 `src/app/api/health/route.ts`）：

| 探针 | 参数 | 作用 |
| --- | --- | --- |
| `startupProbe` | `periodSeconds: 10`、`failureThreshold: 30` | 留出 300 秒给首次/新增迁移；它没过之前另外两个探针不生效，避免迁移期间被 liveness 杀掉 |
| `readinessProbe` | `periodSeconds: 10`、`failureThreshold: 3` | 数据库不可达时 `/api/health` 回 503，Pod 从 Service 摘掉，不再接收流量 |
| `livenessProbe` | `periodSeconds: 30`、`failureThreshold: 5` | 进程卡死兜底重启；数据库长时间不可达也会触发重启，重启后重新跑一次迁移（幂等）再看健康 |

## 6. 备份与恢复

`base/pgdump.yaml` 是每日逻辑备份的 CronJob：`0 2 * * *`（`Asia/Shanghai`），`pg_dump -Fc` 写到
同一个卷的 `_dumps/<库名>-YYYY-MM-DD.dump`，保留最近 7 份；再由 `backup` 命名空间的 restic 定时
备份到 JuiceFS。

手工导出一次：

```bash
kubectl -n sparkflow exec -it db-0 -- pg_dump -U sparkflow sparkflow > backup-$(date +%F).sql
```

恢复顺序：先把应用停下来（`kubectl -n sparkflow scale deploy/sparkflow --replicas=0`）→ 导入 SQL
→ 解包图片卷 → 再把副本数改回 1（启动自动补齐迁移）。图片卷在节点上的路径是
`/mnt/nvme/appdata/sparkflow/uploads`。

## 7. 与 docker compose 部署的差异

`docs/development.md` 第 4 节的 compose 路径只用于本机试跑，差别在于：

| 项 | docker compose | k8s |
| --- | --- | --- |
| 数据库 | `postgres:17-alpine`（compose 内的 db 服务） | `postgres:18`（与 homenas 其他服务一致），StatefulSet `db` |
| 数据卷 | 命名卷 `pgdata` / `uploads` | appdata 静态 PV，hostPath `/mnt/nvme/appdata/sparkflow`（`db/`、`uploads/`、`_dumps/`） |
| 入口 | 直接映射 `${APP_PORT}:3000` | traefik ingress + cert-manager，`sparkflow.mkacg.com` |
| 备份 | 手工 `pg_dump` + tar | CronJob `pg-dump` + restic |

两边共用同一份镜像与同一套环境变量语义（`UPLOAD_DIR` 都是 `/data/uploads`）。
