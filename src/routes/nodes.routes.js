const express = require('express');
const router = express.Router();
const storageNodeService = require('../services/storage-node.service');
const dashboardService = require('../services/dashboard.service');
const websocketService = require('../services/websocket.service');
const { requirePermission } = require('../middleware/auth');

router.use(requirePermission('manage_storage'));

router.get('/', (req, res) => {
  const nodes = storageNodeService.getAllNodes();
  res.json(nodes);
});

router.post('/:id/toggle', async (req, res, next) => {
  try {
    const node = storageNodeService.toggleNode(req.params.id, null, req.user);

    dashboardService.getDashboard().then(data => {
      websocketService.broadcast('dashboard.updated', data);
    }).catch(() => {});

    res.json({
      success: true,
      node
    });
  } catch (err) {
    next(err);
  }
});

router.post('/repair', async (req, res, next) => {
  try {
    const result = await storageNodeService.repairCluster(req.user);

    dashboardService.getDashboard().then(data => {
      websocketService.broadcast('dashboard.updated', data);
    }).catch(() => {});

    res.json(result);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
