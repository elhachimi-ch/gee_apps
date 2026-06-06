/**** GEE Annotation UI – ROI → (Embedding-aligned) Grid → Sentinel Yearly Composite → Annotate ****/

// Set satellite basemap right away
Map.setOptions('SATELLITE');   // or 'HYBRID' for labels on top
// change this to your name
var annotatorName = "Chouaib";

/* ------------------------- CONFIG ------------------------- */
var CLASS_SCHEMA = [
  {id: 0, name: 'homegarden'},
  {id: 1, name: 'crop'},
  {id: 2, name: 'water body'},
  {id: 3, name: 'built up'},
  {id: 4, name: 'forest'},
  {id: 5, name: 'orchard'},
  {id: 6, name: 'mangrove'},
];
var DEFAULT_GEOM_TYPE = 'polygon';
var DEFAULT_YEAR = 2020;  // default year
var sentinelVizBandsList = ['B8', 'B5', 'B4'] // or ['B4','B3','B2'] for rgb 
var LAYER_GEDI = 'GEDI RH100 (ROI)';

var i = 0;
// 1) Load your uploaded shapefile (Table) asset
var study = ee.FeatureCollection('projects/climatefiller-427208/assets/igbm');  // <-- CHANGE THIS

// 2A) Polygon outline style (no fill)
var outline = study.style({
  color: '#00E5FF',
  fillColor: '00000000',
  width: 2
});
Map.addLayer(outline, {}, 'Study area (outline)');

// 3) Zoom to it
Map.centerObject(study, 6); // adjust zoom level as needed




/* ------------------------- HELPERS ------------------------- */

/* ------------------------- DIRECT GEOJSON DOWNLOAD (no Tasks) ------------------------- */
function makeGeoJSONDownloadLink(){
  // Use the flattened FeatureCollection you already build for map/table/export
  var fc = getFlatCollection();

  // Optional: keep only features inside the current ROI
  // if (ROI) fc = fc.filterBounds(ROI);

  // Quick guard
  fc.size().evaluate(function(n){
    if (!n || n === 0) {
      downloadLink.setValue('No annotations to download.');
      downloadLink.setUrl(null);
      return;
    }

    // Ask Earth Engine for a proper download URL (forces file download)
    var url = fc.getDownloadURL({
      format: 'GeoJSON',
      filename: 'annotations_' + selectedYear
      // selectors: ['class_id','class_name','annotator','year','timestamp','geom_type','area_m2'] // optional
    });

    downloadLink.setValue('⬇️ Download annotations_' + selectedYear + '.geojson (' + n + ' features)');
    downloadLink.setUrl(url);
  });
}



function monthlyIndexSeriesAtPoint(pointGeom, startYear, endYear) {
  var start = ee.Date.fromYMD(startYear, 1, 1);
  var end   = ee.Date.fromYMD(endYear + 1, 1, 1);  // exclusive

  var nMonths = end.difference(savestart, 'month').toInt();
  var months  = ee.List.sequence(0, nMonths.subtract(1));

  var fc = ee.FeatureCollection(months.map(function(m){
    var s = start.advance(m, 'month');
    var e = s.advance(1, 'month');

    var s2m = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
      .filterBounds(pointGeom)
      .filterDate(s, e)
      .map(maskS2Clouds);

    // If month is empty, median() returns masked; stats will be null → chart shows gaps.
    var img = s2m.median();
    var withIdx = addS2Indices(img).select(['NDVI','NDBI','NDBIRE','MNDWI']);

    var stats = withIdx.reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: ee.Geometry(pointGeom).buffer(20), // ~20 m radius to stabilize single-pixel noise
      scale: 20,
      bestEffort: true,
      maxPixels: 1e13
    });

    return ee.Feature(null, stats).set({
      date:  s,                                // Date prop → nice time axis
      year:  s.get('year'),
      month: s.get('month')
    });
  }));

  return fc;
}


function addLegendSpectral(vis, title) {
  
  if(i > 0){
    print("Legend shown")
    return
  }
  
  
  // ColorBrewer Spectral (11) from low→high; reverse if you prefer
  var spectral = [
    '#5E4FA2','#3288BD','#66C2A5','#ABDDA4','#E6F598',
    '#FFFFBF','#FEE08B','#FDAE61','#F46D43','#D53E4F','#9E0142'
  ];
  // If a custom palette was passed, use it; otherwise default to Spectral.
  var palette = vis.palette || spectral;

  // Create a 0..1 ramp using longitude over a unit bbox (0..1)
  var ramp = ee.Image.pixelLonLat().select('longitude'); // values == x
  var colorbar = ui.Thumbnail({
    image: ramp,  // we’ll map 0..1 across the width
    params: {
      bbox: [0, 0, 1, 0.1],    // 1:10 aspect box
      dimensions: '256x20',
      min: 0,                  // force 0..1 domain
      max: 1,
      palette: palette,
      format: 'png'
    },
    style: {stretch: 'horizontal', margin: '4px 8px', maxHeight: '28px'}
  });

  var legendLabels = ui.Panel({
    layout: ui.Panel.Layout.flow('horizontal'),
    widgets: [
      ui.Label(String(vis.min), {margin: '0 8px 0 0'}),
      ui.Label('→', {margin: '0 8px'}),
      ui.Label(String(vis.max) + ' m', {margin: '0 0 0 8px'})
    ]
  });

  var panel = ui.Panel({
    widgets: [
      ui.Label(title, {fontWeight: 'bold', fontSize: '12px', margin: '0 0 4px 0'}),
      colorbar,
      legendLabels
    ],
    style: {position: 'bottom-left', padding: '8px', backgroundColor: 'white'}
  });

  Map.add(panel);
  i++;
  return panel;
}



// ---- Indices on S2 (SR_HARMONIZED) ----
function addS2Indices(img) {
  img = img.toFloat();
  var ndvi   = img.normalizedDifference(['B8',  'B4']).rename('NDVI');    // NIR, Red
  var ndbi   = img.normalizedDifference(['B11', 'B8']).rename('NDBI');    // SWIR1, NIR
  var ndbire = img.normalizedDifference(['B8A', 'B5']).rename('NDBIRE');  // SWIR1, RE1
  var mndwi  = img.normalizedDifference(['B3',  'B8']).rename('MNDWI');  // Green, SWIR1
  return img.addBands([ndvi, ndbi, ndbire, mndwi]);
}

// Return the currently selected point (or polygon centroid) from the drawing layer
function getSelectedPoint() {
  var g = getLatestSketchGeometry();
  if (!g) return null;
  var gt = ee.Geometry(g);
  var t  = gt.type();
  return ee.Algorithms.If(
    t.equals('Point'),
    gt,
    // If it's not a point, take centroid (and print a heads-up once on client)
    gt.centroid(1)
  );
}

// Build yearly (median) S2 composite and sample indices at a point (with small buffer)
function yearlyIndexSeriesAtPoint(pointGeom, startYear, endYear) {
  var years = ee.List.sequence(startYear, endYear);
  var fc = ee.FeatureCollection(
    years.map(function(y){
      y = ee.Number(y);
      var start = ee.Date.fromYMD(y, 1, 1);
      var end   = start.advance(1, 'year');

      var s2yr = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
        .filterDate(start, end)
        .filterBounds(pointGeom)
        .map(maskS2Clouds)
        .median();

      var withIdx = addS2Indices(s2yr).select(['NDVI','NDBI','NDBIRE','MNDWI']);

      // sample a tiny neighborhood to reduce single-pixel noise
      var stats = withIdx.reduceRegion({
        reducer: ee.Reducer.mean(),
        geometry: ee.Geometry(pointGeom).buffer(20), // ~20 m radius
        scale: 20,
        bestEffort: true,
        maxPixels: 1e13
      });

      return ee.Feature(null, stats).set('year', y);
    })
  );
  return fc;
}


// Helper: find the latest finished sketch layer (has a real geometry)
function getLatestFinishedSketch() {
  var count = dt.layers().length();
  for (var idx = count - 1; idx >= 0; idx--) {
    var layer = dt.layers().get(idx);
    // If the layer doesn't expose an EeObject (not finished), skip it
    var eeObj = layer && layer.getEeObject ? layer.getEeObject() : null;
    if (eeObj) {
      // Return both the layer handle and the geometry
      return { layer: layer, geom: ee.Geometry(eeObj) };
    }
  }
  return null; // no finished sketch found
}


/* ------------------------- SIMPLE UI HELPERS ------------------------- */
function sep () { return ui.Panel([], null, {height:'1px', backgroundColor:'#e0e0e0', margin:'8px 0'}); }
function removeLayerByName(name){
  for (var i = Map.layers().length() - 1; i >= 0; i--) {
    var lyr = Map.layers().get(i);
    if (lyr.getName() === name) Map.layers().remove(lyr);
  }
}

/* ------------------------- DRAWING TOOLS ------------------------- */
var dt = Map.drawingTools();
dt.setShown(true);
dt.setLinked(false);
function resetDrawing() {
  try { dt.stop(); } catch (e) {}
  while (dt.layers().length() > 0) dt.layers().remove(dt.layers().get(0));
}

/* ------------------------- STATE ------------------------- */
var sessionFeatures = [];       // grows across ROIs (append)
var currentClass;
var ROI = null;                 // ee.Geometry drawn by the user
var grid = null;                // embedding-aligned grid over ROI
var selectedYear = DEFAULT_YEAR;

var LAYER_SAVED = ui.Map.Layer(ee.FeatureCollection([]), {color:'#ffcc00'}, 'Saved annotations');
Map.layers().add(LAYER_SAVED);

var LAYER_ROI = 'ROI (outline)';
var LAYER_GRID = 'Grid (Embedding-aligned)';
var LAYER_S2 = 'Sentinel-2 yearly composite';

/* ------------------------- WIDGETS ------------------------- */


// ---------- Add legend ----------


// ——— Annotator name input ———
var annotatorInput = ui.Textbox({
  placeholder: 'Annotator name',
  value: annotatorName,
  style: {width: '180px'}
});
var setAnnotatorBtn = ui.Button({
  label: 'Set',
  onClick: function () {
    var v = annotatorInput.getValue();
    if (v && String(v).trim().length) {
      annotatorName = String(v).trim();
      print('Annotator set to: ' + annotatorName);
    } else {
      print('Annotator is empty — keeping: ' + annotatorName);
    }
  }
});


var monthlyChartPanel = ui.Panel();
var checkMonthlyBtn = ui.Button({
  label: '📈 Check (Monthly)',
  onClick: function(){
    if (!ROI) { print('Set the ROI first.'); return; }

    var sel = getSelectedPoint && getSelectedPoint();
    if (!sel) { print('Draw/select a POINT (or any shape; centroid will be used) and try again.'); return; }

    ROI.contains(ee.Geometry(sel), 1).evaluate(function(isInside){
      if (!isInside) { print('Selected point must be inside the ROI.'); return; }

      var g = getLatestSketchGeometry();
      if (g && ee.Geometry(g).type().getInfo() !== 'Point') {
        print('Note: Non-point geometry detected. Using its centroid for the time series.');
      }

      monthlyChartPanel.clear();

      var fc = monthlyIndexSeriesAtPoint(sel, 2019, 2024).sort('date');

      var chart = ui.Chart.feature.byFeature(fc, 'date', ['MNDWI','NDVI','NDBI','NDBIRE'])
        .setChartType('LineChart')
        .setOptions({
          title: 'Sentinel-2 Indices at Selected Point — Monthly (2019–2024)',
          hAxis: { title: 'Date' },
          vAxis: { title: 'Index value' },
          lineWidth: 2,
          pointSize: 2,
          legend: { position: 'bottom' },
          explorer: { axis: 'horizontal', keepInBounds: true, maxZoomIn: 8.0 }
        });

      monthlyChartPanel.add(chart);
    });
  }
});


// ---- Time series panel & button ----
var indicesChartPanel = ui.Panel();
var checkBtn = ui.Button({
  label: '✅ Check (Point)',
  onClick: function(){
    if (!ROI) { print('Set the ROI first.'); return; }

    var sel = getSelectedPoint();
    if (!sel) { print('Draw/select a POINT (or any shape; centroid will be used) and try again.'); return; }

    // Ensure the selected point lies inside the ROI
    ROI.contains(ee.Geometry(sel), 1).evaluate(function(isInside){
      if (!isInside) { print('Selected point must be inside the ROI.'); return; }

      // If selection was a polygon, we used its centroid — notify once
      var g = getLatestSketchGeometry();
      if (g && ee.Geometry(g).type().getInfo() !== 'Point') {
        print('Note: You drew a non-point geometry. Using its centroid for the time series.');
      }

      indicesChartPanel.clear();
      var fc = yearlyIndexSeriesAtPoint(sel, 2019, 2024);

      var chart = ui.Chart.feature.byFeature(fc, 'year', ['MNDWI','NDVI','NDBI','NDBIRE'])
        .setChartType('LineChart')
        .setOptions({
          title: 'Sentinel-2 Indices at Selected Point — 2019–2024',
          hAxis: { title: 'Year', viewWindowMode: 'explicit', viewWindow: {min:2019, max:2024} },
          vAxis: { title: 'Index value' },
          lineWidth: 2,
          pointSize: 4,
          legend: { position: 'bottom' }
        });

      indicesChartPanel.add(chart);
    });
  }
});



// Classes
var classLabels = CLASS_SCHEMA.map(function(c){ return c.id + ' — ' + c.name; });
var labelToClass = {}; CLASS_SCHEMA.forEach(function(c){ labelToClass[c.id + ' — ' + c.name] = c; });

var classDropdown = ui.Select({
  items: classLabels,
  value: classLabels[0],
  onChange: function(label){ currentClass = labelToClass[label]; }
});
currentClass = labelToClass[classDropdown.getValue()];

// Geometry type for annotation
var geomTypeToggle = ui.Select({
  items: ['polygon', 'point'],
  value: DEFAULT_GEOM_TYPE,
  onChange: function(v){ setDrawingMode(v); }
});

// Year picker (auto-load S2 over ROI; grid stays the same)
var years = ee.List.sequence(2017, 2025).map(function(y){ return ee.Number(y).format('%d'); }).getInfo();
var yearSelect = ui.Select({
  items: years,
  value: String(DEFAULT_YEAR),
  onChange: function(value){
    selectedYear = parseInt(value, 10);
    if (ROI) loadS2YearlyCompositeIntoROI(ROI, selectedYear);
  }
});

// ROI controls
var roiShapeSelect = ui.Select({items:['rectangle','polygon'], value:'rectangle'});
var selectRoiBtn = ui.Button({
  label: '✏️ Draw ROI',
  onClick: function(){
    resetDrawing();
    var shape = roiShapeSelect.getValue();
    if (['rectangle','polygon'].indexOf(shape) === -1) shape = 'rectangle';
    dt.setDrawModes([shape]);
    dt.setShape(shape);
    dt.draw();
    print('Draw the ROI on the map, then click “Set ROI from Sketch”.');
  }
});

var setRoiBtn = ui.Button({
  label: '✅ Set ROI from Sketch',
  onClick: function () {
    // Find the latest finished sketch (handles placeholder layers)
    var found = getLatestFinishedSketch();

    var geom = found.geom;
    var gType = geom.type().getInfo();

    // Enforce polygonal ROI (rectangles come through as Polygon)
    if (gType !== 'Polygon' && gType !== 'MultiPolygon') {
      alert('Please draw your ROI first, then click “✅ Set ROI from Sketch”.');
      return;
    }

    // Accept the geometry as ROI
    ROI = geom.simplify(1);

    // Remove only this sketch layer (keep others intact)
    dt.layers().remove(found.layer);

    // Draw a clean outline layer for the ROI
    removeLayerByName(LAYER_ROI);
    Map.addLayer(ee.FeatureCollection([ee.Feature(ROI)]).style({
      color: '#eb2b0e', fillColor: '00000000', width: 2
    }), {}, LAYER_ROI);
    Map.centerObject(ROI, 16);

    // Refresh data layers
    loadS2YearlyCompositeIntoROI(ROI, selectedYear);
    updateGEDI();
  }
});

// Save / Undo / Clear / Export
var saveGeomBtn = ui.Button({ label: '💾 Save geometry', style:{stretch:'horizontal'}, onClick: saveCurrentGeometry });
var undoLastBtn = ui.Button({ label: '↩️ Remove last saved', style:{stretch:'horizontal'}, onClick: function(){
  if (sessionFeatures.length > 0) { sessionFeatures.pop(); refreshSavedLayer(); updateAnnotationsTable(); }
}});
var clearAllBtn = ui.Button({ label: '🧹 Clear all (session)', style:{stretch:'horizontal', color:'white', backgroundColor:'#c62828'}, onClick: function(){
  sessionFeatures = []; refreshSavedLayer(); updateAnnotationsTable();
}});
// var exportDriveBtn = ui.Button({ label: '📤 Export to Drive (GeoJSON)', onClick: function(){ exportCollection('DRIVE'); }});
// var exportAssetBtn = ui.Button({ label: '📦 Export to Asset', onClick: function(){ exportCollection('ASSET'); }});



// Direct download (no Tasks tab)
var downloadLink = ui.Label('', {}, null);
var downloadBtn = ui.Button({
  label: '⬇️ Download GeoJSON',
  onClick: makeGeoJSONDownloadLink,
  style: {stretch: 'horizontal'}
});



// Annotations table placeholder
var annotationsTablePanel = ui.Panel(); // we will replace its contents on refresh

// Panel
var panel = ui.Panel({
  style: {width: '420px'},
  widgets: [
    ui.Label('🧭 GEE Annotation Interface (ROI → Embedding grid → S2 yearly composite)', {fontWeight:'bold', fontSize:'16px'}),
    
    // Annotator name
    ui.Label('Annotator —', {fontWeight:'bold'}),
    ui.Panel([ui.Label('Name:'), annotatorInput, setAnnotatorBtn], ui.Panel.Layout.flow('horizontal')),
    sep(),
    
    ui.Label('1) ROI —', {fontWeight:'bold'}),
    ui.Panel([ui.Label('Shape:'), roiShapeSelect, selectRoiBtn], ui.Panel.Layout.flow('horizontal')),
    ui.Panel([setRoiBtn], ui.Panel.Layout.flow('horizontal')),
    sep(),
    ui.Label('2) Sentinel Composite Year', {fontWeight:'bold'}),
    ui.Panel([ui.Label('Year:'), yearSelect], ui.Panel.Layout.flow('horizontal')),
    sep(),
    ui.Label('3) Annotation', {fontWeight:'bold'}),
    ui.Panel([ui.Label('Class:'), classDropdown], ui.Panel.Layout.flow('horizontal')),
    ui.Panel([ui.Label('Geometry:'), geomTypeToggle], ui.Panel.Layout.flow('horizontal')),
    saveGeomBtn, undoLastBtn, clearAllBtn,
    sep(),
    ui.Label('4) Saved Annotations (Table)', {fontWeight:'bold'}),
    annotationsTablePanel,
    sep(),
    
    ui.Label('5) Export', {fontWeight:'bold'}),
    // exportDriveBtn, exportAssetBtn,
    downloadBtn,
    downloadLink,
    sep(),
    
    ui.Label('Diagnosis of Annual Time Series Indicies (2019–2024)', {fontWeight:'bold'}),
    ui.Panel([ui.Label('MNDWI, NDVI, NDBI, NDBIRE:'), checkBtn], ui.Panel.Layout.flow('horizontal')),
    indicesChartPanel,
    sep(),
    
    sep(),
    ui.Label('Diagnosis of Monthly Time Series Indices (Monthly 2019–2024) —', {fontWeight:'bold'}),
    ui.Panel([ui.Label('MNDWI, NDVI, NDBI, NDBIRE:'), checkMonthlyBtn], ui.Panel.Layout.flow('horizontal')),
    monthlyChartPanel,
    
    

    ui.Label('Tips: Change the year to reload the Sentinel-2 composite over the ROI. Drawing a new ROI keeps your previous annotations and replaces the ROI outline.')
  ]
});
ui.root.insert(0, panel);

/* ------------------------- INIT ------------------------- */
setDrawingMode(DEFAULT_GEOM_TYPE);
updateAnnotationsTable();  // start with empty table

/* ------------------------- GRID (embedding-aligned, static) ------------------------- */
// Build grid aligned to GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL (year-independent)
function buildEmbeddingGridStatic(region){
  // Get one image to read its native projection (no evaluate)
  var embFirst = ee.Image(ee.ImageCollection('GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL').first());

  // If the collection were empty, embFirst would be a "null" image at runtime.
  // Use a try/paint guard by forcing a benign op that will throw if null:
  var proj = embFirst.projection();         // ee.Projection
  var scale = proj.nominalScale();          // ee.Number

  // Pixel coordinate grid in the embedding projection
  var coords = ee.Image.pixelCoordinates(proj);
  var cells = coords.select('x').multiply(1e6).add(coords.select('y')).toInt();

  // Vectorize cell IDs over the ROI
  grid = cells.reduceToVectors({
    geometry: region,
    scale: scale,
    labelProperty: 'cell',
    geometryType: 'polygon',
    maxPixels: 1e13
  });

  // Draw returns an IMAGE (safe for Map.addLayer)
  removeLayerByName(LAYER_GRID);
  Map.addLayer(grid.draw({color:'#666', strokeWidth:1}), {}, LAYER_GRID);
}


// Returns a flattened ee.FeatureCollection (MultiPoints → individual Points)
// and ensures 'area_m2' is present (0 for points/lines).
function getFlatCollection(){
  var fcFlat = flattenSessionFeatures()
    .map(function(f){
      var a = ee.Geometry(f.geometry()).area(1);
      return f.set({'area_m2': a});
    });
  return fcFlat;
}



/* ------------------------- Helpers ------------------------- */
// SENTINEL-2 YEARLY COMPOSITE
function loadS2YearlyCompositeIntoROI(region, year){
  var start = ee.Date.fromYMD(year, 1, 1);
  var end   = ee.Date.fromYMD(year + 1, 1, 1);

  var s2 = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
    .filterBounds(region)
    .filterDate(start, end)
    .map(maskS2Clouds);

  var img = ee.Image(s2.median()).clip(region);
  
  removeLayerByName(LAYER_S2);
  Map.addLayer(img, {min:0, max:3000, bands:sentinelVizBandsList}, LAYER_S2);
  print('Loaded Sentinel-2 yearly composite for ' + year + ' over ROI.');
}

function maskS2Clouds(img){
  var qa = img.select('QA60');
  var cloud = qa.bitwiseAnd(1<<10).neq(0);
  var cirrus = qa.bitwiseAnd(1<<11).neq(0);
  var mask = cloud.or(cirrus).not();
  return img.updateMask(mask);
}

/* ------------------------- ANNOTATION LOGIC ------------------------- */
function setDrawingMode(kind){
  resetDrawing();
  var mode = (kind === 'point') ? 'point' : 'polygon';
  dt.setDrawModes([mode]);
  dt.setShape(mode);
  dt.draw();
}

function getLatestSketchGeometry(){
  var n = dt.layers().length();
  if (n === 0) return null;
  var sketch = dt.layers().get(n - 1);
  return sketch.getEeObject();
}


// Returns an ee.FeatureCollection where MultiPoints are exploded into individual Points.
// Returns an ee.FeatureCollection where MultiPoints are exploded into individual Points.
// Other geometries pass through unchanged.
// Returns a FeatureCollection where MultiPoints are exploded into individual Points.
// Other geometries pass through unchanged.
function flattenSessionFeatures(){
  var fcFlat = ee.FeatureCollection([]);

  sessionFeatures.forEach(function(f){
    var feat = ee.Feature(f);
    var geom = feat.geometry();

    // Prefer stored 'geom_type' if present, else compute
    var typ = ee.String(ee.Algorithms.If(feat.get('geom_type'), feat.get('geom_type'), geom.type()));

    // Build both branches as FeatureCollections
    var chunkMulti = ee.FeatureCollection(
      ee.List(geom.coordinates()).map(function(c){
        var pt = ee.Geometry.Point(c);
        var nf = ee.Feature(pt).copyProperties(feat);
        return nf.set('geom_type','Point').set('area_m2', 0);
      })
    );

    var chunkSingle = ee.FeatureCollection(
      ee.List([ feat.set('area_m2', ee.Geometry(geom).area(1)) ])
    );

    // Choose the right chunk (always a FeatureCollection)
    var chunk = ee.FeatureCollection(
      ee.Algorithms.If(ee.Algorithms.IsEqual(typ, 'MultiPoint'), chunkMulti, chunkSingle)
    );

    fcFlat = fcFlat.merge(chunk);
  });

  return fcFlat;
}


function saveCurrentGeometry(){
  var geom = getLatestSketchGeometry();
  if (!geom) { print('No geometry found. Draw with the ✏️ toolbar.'); return; }
  if (!ROI)  { print('Set the ROI first.'); return; }

  // Validate it's fully inside ROI; if not, alert and clear the sketch.
  ROI.contains(geom, 1).evaluate(function(isInside){
    if (!isInside) {
      alert('⚠️ Some of your annotations are outside the ROI. Please delete them and save again.');
      // Remove the current drawing so the user can try again
      
      return;
    }

    var gType = geom.type(); // client string

    // Common properties
    var baseProps = {
      class_id:   currentClass.id,
      class_name: currentClass.name,
      annotator:  ee.String(annotatorName),
      timestamp:  ee.Date(Date.now()).format('YYYY-MM-dd HH:mm:ss'),
      year:       selectedYear,
      geom_type:  gType
    };

    // Helper to push a single feature (Point/Polygon/etc.)
    function pushFeature(g){
      var f = ee.Feature(g).set(baseProps);
      f = f.set('area_m2', ee.Geometry(g).area(1)); // 0 for points/lines
      sessionFeatures.push(f);
    }

    if (gType === 'MultiPoint') {
      // explode MultiPoint into Points BEFORE saving
      var coords = ee.List(ee.Geometry(geom).coordinates());
      var ptsFC = ee.FeatureCollection(coords.map(function(c){
        var pt = ee.Geometry.Point(c);
        var f  = ee.Feature(pt).set(baseProps);
        return f.set('geom_type', 'Point')
                .set('area_m2', 0);
      }));

      // Bring the features to the client-side array (as ee.Feature objects)
      ptsFC.toList(1e6).evaluate(function(list){
        list.forEach(function(featDict){
          sessionFeatures.push(ee.Feature(featDict));
        });
        refreshSavedLayer();
        updateAnnotationsTable();
        resetDrawing();
      });

    } else {
      // Point / Polygon / others saved as-is
      pushFeature(geom);
      refreshSavedLayer();
      updateAnnotationsTable();
      resetDrawing();
    }
  });
}

function refreshSavedLayer(){
  var fcFlat = flattenSessionFeatures();      // <-- flattened!
  LAYER_SAVED.setEeObject(fcFlat);
  LAYER_SAVED.setVisParams({color:'#ffcc00'});
  fcFlat.size().evaluate(function(n){
    LAYER_SAVED.setName('Saved annotations (' + n + ')');
  });
}


/* ------------------------- ANNOTATIONS TABLE ------------------------- */
function updateAnnotationsTable(){
  annotationsTablePanel.clear();

  if (sessionFeatures.length === 0) {
    annotationsTablePanel.add(ui.Label('No annotations yet.'));
    return;
  }

  var fcFlat = flattenSessionFeatures()    // <-- flattened!
    .map(function(f){
      // ensure area_m2 is present and numeric
      var a = ee.Geometry(f.geometry()).area(1);
      return f.set({'area_m2': a});
    });

  var cols = ['class_id','class_name','annotator','year','timestamp','geom_type','area_m2'];

  var table = ui.Chart.feature.byFeature(fcFlat, 'system:index', cols)
               .setChartType('Table')
               .setOptions({allowHtml:true, page:'enable', pageSize:10});

  annotationsTablePanel.add(table);
}

/* ------------------------- EXPORT ------------------------- */
function exportCollection(where){
  // Use the flattened collection
  var fcFlat = getFlatCollection();

  // Quick guard (client-side count for usability)
  fcFlat.size().evaluate(function(n){
    if (!n || n === 0) { print('Nothing to export.'); return; }

    if (where === 'DRIVE') {
      Export.table.toDrive({
        collection: fcFlat,
        description: 'annotations_flat_export_' + Date.now(),
        fileNamePrefix: 'annotations_flat_export',
        fileFormat: 'GeoJSON'
      });
      print('Drive export (flattened) started — check the Tasks tab.');
    } else {
      Export.table.toAsset({
        collection: fcFlat,
        description: 'annotations_flat_to_asset_' + Date.now(),
        assetId: 'users/your_username/annotations_asset' // ← change me
      });
      print('Asset export (flattened) started — check the Tasks tab.');
    }
  });
}

// Mask poor-quality shots if the band exists; otherwise pass-through
function qualityMask(img){
  var hasQA = img.bandNames().contains('quality_flag');
  return ee.Image(ee.Algorithms.If(
    hasQA,
    img.updateMask(img.select('quality_flag').eq(1)),
    img
  ));
}

// Clip to current ROI if present
function clipToROI(img){
  return ROI ? img.clip(ROI) : img;
}


// Build & add GEDI layer (RH100) only within ROI
function updateGEDI(){
  if (!ROI) { return; }
  removeLayerByName(LAYER_GEDI);

  var gediCollection = ee.ImageCollection('LARSE/GEDI/GEDI02_A_002_MONTHLY')
    .filterDate("2020-01-01", "2020-12-31")
    .map(qualityMask)
    .map(clipToROI)
    .select('rh100');

  // Reduce monthly stack to one image for display (median works well)
  var gediImg = gediCollection.mean();

  var gediVis = {
  min: 0,
  max: 45, // or 60 if you want to include very tall canopies
  palette: [
      '#5E4FA2','#3288BD','#66C2A5','#ABDDA4','#E6F598',
      '#FFFFBF','#FEE08B','#FDAE61','#F46D43','#D53E4F','#9E0142'
    ]
  };

  Map.addLayer(gediImg, gediVis, 'GEDI rh100 (2020 mean)');
  
  addLegendSpectral(gediVis, 'GEDI RH100 (m)');
}



