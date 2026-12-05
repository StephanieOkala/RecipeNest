require("dotenv").config();

const express = require("express");
const mysql = require("mysql2");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const bcrypt = require("bcryptjs");
const session = require("express-session");

const { v2: cloudinary } = require("cloudinary");

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

const app = express();
const PORT = process.env.PORT || 3000;

// ==========================================
// DIRECTORIES
// ==========================================



// ==========================================
// MIDDLEWARE
// ==========================================

app.use(express.json());

app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: false,
        sameSite: "lax",
        maxAge: 24 * 60 * 60 * 1000
    }
}));

app.use(express.static(path.join(__dirname, "public")));

function requireAuth(req, res, next) {
    if (!req.session.userId) {
        return res.status(401).json({
            message: "Please log in to continue."
        });
    }

    next();
}

// ==========================================
// DATABASE CONNECTION
// ==========================================


const db = mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: process.env.DB_SSL === "true" ? {} : undefined
});

db.connect(err => {
    if (err) {
        console.error("Database connection failed:", err.message);
        return;
    }

    console.log("RecipeNest connected to MySQL!");
});


// ==========================================
// NOTIFICATION HELPER
// ==========================================

function createNotification(
    recipientId,
    actorId,
    type,
    message,
    link
) {
    if (
        !recipientId ||
        !actorId ||
        Number(recipientId) === Number(actorId)
    ) {
        return;
    }

    const sql = `
        INSERT INTO notifications
        (recipient_id, actor_id, type, message, link)
        VALUES (?, ?, ?, ?, ?)
    `;

    db.query(
        sql,
        [recipientId, actorId, type, message, link],
        err => {
            if (err) {
                console.error("Notification creation error:", err);
            }
        }
    );
}

// ==========================================
// IMAGE UPLOAD CONFIGURATION
// ==========================================
// ==========================================
// CLOUDINARY UPLOAD CONFIGURATION
// ==========================================

const storage = multer.memoryStorage();

const upload = multer({
    storage,
    limits: {
        fileSize: 5 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith("image/")) {
            cb(null, true);
        } else {
            cb(new Error("Only image files are allowed."));
        }
    }
});

const videoUpload = multer({
    storage,
    limits: {
        fileSize: 100 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowedTypes = [
            "video/mp4",
            "video/webm",
            "video/quicktime"
        ];

        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error("Only MP4, WebM and MOV videos are allowed."));
        }
    }
});

// Upload a file to Cloudinary
function uploadToCloudinary(file, folder, resourceType) {
    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
            {
                folder,
                resource_type: resourceType
            },
            (error, result) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(result);
                }
            }
        );

        stream.end(file.buffer);
    });
}

// ==========================================
// PUBLIC RECIPE ROUTES
// ==========================================

// GET ALL RECIPES

app.get("/api/recipes", (req, res) => {
    const sql = `
        SELECT
            recipes.*,
            users.id AS uploader_id,
            users.username AS uploader_name,
            users.profile_picture AS uploader_picture
        FROM recipes
        LEFT JOIN users ON recipes.user_id = users.id
        ORDER BY recipes.created_at DESC
    `;

    db.query(sql, (err, rows) => {
        if (err) {
            console.error(err);

            return res.status(500).json({
                message: "Could not load recipes."
            });
        }

        res.json(rows);
    });
});

// GET ONE RECIPE

app.get("/api/recipes/:id", (req, res) => {
    const sql = `
        SELECT
            recipes.*,
            users.id AS uploader_id,
            users.username AS uploader_name,
            users.profile_picture AS uploader_picture
        FROM recipes
        LEFT JOIN users ON recipes.user_id = users.id
        WHERE recipes.id = ?
    `;

    db.query(sql, [req.params.id], (err, rows) => {
        if (err) {
            console.error("Recipe details error:", err);

            return res.status(500).json({
                message: "Could not load recipe details."
            });
        }

        if (rows.length === 0) {
            return res.status(404).json({
                message: "Recipe not found."
            });
        }

        res.json(rows[0]);
    });
});

// ==========================================
// RECIPE COMMENTS
// ==========================================

// GET COMMENTS FOR A RECIPE

app.get("/api/recipes/:id/comments", (req, res) => {
    const recipeId = req.params.id;

    if (!/^\d+$/.test(recipeId)) {
        return res.status(400).json({
            message: "Invalid recipe ID."
        });
    }

    const sql = `
        SELECT
            comments.id,
            comments.recipe_id,
            comments.user_id,
            comments.comment,
            comments.created_at,
            comments.updated_at,
            users.username,
            users.profile_picture
        FROM comments
        JOIN users ON comments.user_id = users.id
        WHERE comments.recipe_id = ?
        ORDER BY comments.created_at DESC
    `;

    db.query(sql, [recipeId], (err, results) => {
        if (err) {
            console.error("Load comments error:", err);

            return res.status(500).json({
                message: "Could not load comments."
            });
        }

        res.json(results);
    });
});

// POST A RECIPE COMMENT

app.post("/api/recipes/:id/comments", requireAuth, (req, res) => {
    const recipeId = req.params.id;
    const userId = req.session.userId;
    const comment = (req.body.comment || "").trim();

    if (!/^\d+$/.test(recipeId)) {
        return res.status(400).json({
            message: "Invalid recipe ID."
        });
    }

    if (!comment || comment.length > 2000) {
        return res.status(400).json({
            message: "Comment must contain 1–2000 characters."
        });
    }

    db.query(
        "SELECT id, user_id FROM recipes WHERE id = ?",
        [recipeId],
        (err, recipes) => {
            if (err) {
                return res.status(500).json({
                    message: "Database error."
                });
            }

            if (recipes.length === 0) {
                return res.status(404).json({
                    message: "Recipe not found."
                });
            }

            const recipeOwner = recipes[0].user_id;

            const sql = `
                INSERT INTO comments (recipe_id, user_id, comment)
                VALUES (?, ?, ?)
            `;

            db.query(
                sql,
                [recipeId, userId, comment],
                (insertErr, result) => {
                    if (insertErr) {
                        console.error("Post comment error:", insertErr);

                        return res.status(500).json({
                            message: "Could not post comment."
                        });
                    }

                    createNotification(
                        recipeOwner,
                        userId,
                        "comment",
                        "commented on your recipe.",
                        `recipe.html?id=${recipeId}#comment-${result.insertId}`
                    );

                    res.status(201).json({
                        message: "Comment posted successfully!",
                        id: result.insertId
                    });
                }
            );
        }
    );
});

// EDIT YOUR OWN RECIPE COMMENT

app.put("/api/comments/:id", requireAuth, (req, res) => {
    const commentId = req.params.id;
    const userId = req.session.userId;
    const comment = (req.body.comment || "").trim();

    if (!/^\d+$/.test(commentId)) {
        return res.status(400).json({
            message: "Invalid comment ID."
        });
    }

    if (!comment || comment.length > 2000) {
        return res.status(400).json({
            message: "Comment must contain 1–2000 characters."
        });
    }

    const sql = `
        UPDATE comments
        SET comment = ?
        WHERE id = ? AND user_id = ?
    `;

    db.query(sql, [comment, commentId, userId], (err, result) => {
        if (err) {
            console.error("Edit comment error:", err);

            return res.status(500).json({
                message: "Could not update comment."
            });
        }

        if (result.affectedRows === 0) {
            return res.status(404).json({
                message: "Comment not found or you cannot edit it."
            });
        }

        res.json({
            message: "Comment updated successfully!"
        });
    });
});

// DELETE YOUR OWN RECIPE COMMENT

app.delete("/api/comments/:id", requireAuth, (req, res) => {
    const commentId = req.params.id;
    const userId = req.session.userId;

    if (!/^\d+$/.test(commentId)) {
        return res.status(400).json({
            message: "Invalid comment ID."
        });
    }

    db.query(
        "DELETE FROM comments WHERE id = ? AND user_id = ?",
        [commentId, userId],
        (err, result) => {
            if (err) {
                console.error("Delete comment error:", err);

                return res.status(500).json({
                    message: "Could not delete comment."
                });
            }

            if (result.affectedRows === 0) {
                return res.status(404).json({
                    message: "Comment not found or you cannot delete it."
                });
            }

            res.json({
                message: "Comment deleted successfully!"
            });
        }
    );
});

// ==========================================
// RECIPE COMMENT REPLIES
// ==========================================

// GET REPLIES

app.get("/api/comments/:id/replies", (req, res) => {
    const commentId = req.params.id;

    if (!/^\d+$/.test(commentId)) {
        return res.status(400).json({
            message: "Invalid comment ID."
        });
    }

    const sql = `
        SELECT
            comment_replies.id,
            comment_replies.comment_id,
            comment_replies.user_id,
            comment_replies.reply,
            comment_replies.created_at,
            comment_replies.updated_at,
            users.username,
            users.profile_picture
        FROM comment_replies
        JOIN users ON comment_replies.user_id = users.id
        WHERE comment_replies.comment_id = ?
        ORDER BY comment_replies.created_at ASC
    `;

    db.query(sql, [commentId], (err, results) => {
        if (err) {
            console.error("Load replies error:", err);

            return res.status(500).json({
                message: "Could not load replies."
            });
        }

        res.json(results);
    });
});

// POST A RECIPE REPLY

app.post("/api/comments/:id/replies", requireAuth, (req, res) => {
    const commentId = req.params.id;
    const userId = req.session.userId;
    const reply = (req.body.reply || "").trim();

    if (!/^\d+$/.test(commentId)) {
        return res.status(400).json({
            message: "Invalid comment ID."
        });
    }

    if (!reply || reply.length > 2000) {
        return res.status(400).json({
            message: "Reply must contain 1–2000 characters."
        });
    }

    const sql = `
        SELECT
            comments.id,
            comments.recipe_id,
            comments.user_id AS comment_owner,
            recipes.user_id AS recipe_owner
        FROM comments
        JOIN recipes ON comments.recipe_id = recipes.id
        WHERE comments.id = ?
    `;

    db.query(sql, [commentId], (err, comments) => {
        if (err) {
            console.error("Find comment error:", err);

            return res.status(500).json({
                message: "Database error."
            });
        }

        if (comments.length === 0) {
            return res.status(404).json({
                message: "Comment not found."
            });
        }

        const originalComment = comments[0];

        db.query(
            `INSERT INTO comment_replies (comment_id, user_id, reply)
             VALUES (?, ?, ?)`,
            [commentId, userId, reply],
            (insertErr, result) => {
                if (insertErr) {
                    console.error("Post reply error:", insertErr);

                    return res.status(500).json({
                        message: "Could not post reply."
                    });
                }

                const link =
                    `recipe.html?id=${originalComment.recipe_id}#comment-${commentId}`;

                createNotification(
                    originalComment.comment_owner,
                    userId,
                    "reply",
                    "replied to your comment.",
                    link
                );

                if (
                    Number(originalComment.recipe_owner) !==
                    Number(originalComment.comment_owner)
                ) {
                    createNotification(
                        originalComment.recipe_owner,
                        userId,
                        "reply",
                        "replied to a comment on your recipe.",
                        link
                    );
                }

                res.status(201).json({
                    message: "Reply posted successfully!",
                    id: result.insertId
                });
            }
        );
    });
});

// EDIT YOUR OWN RECIPE REPLY

app.put("/api/replies/:id", requireAuth, (req, res) => {
    const replyId = req.params.id;
    const userId = req.session.userId;
    const reply = (req.body.reply || "").trim();

    if (!/^\d+$/.test(replyId)) {
        return res.status(400).json({
            message: "Invalid reply ID."
        });
    }

    if (!reply || reply.length > 2000) {
        return res.status(400).json({
            message: "Reply must contain 1–2000 characters."
        });
    }

    db.query(
        `UPDATE comment_replies
         SET reply = ?
         WHERE id = ? AND user_id = ?`,
        [reply, replyId, userId],
        (err, result) => {
            if (err) {
                console.error("Edit reply error:", err);

                return res.status(500).json({
                    message: "Could not update reply."
                });
            }

            if (result.affectedRows === 0) {
                return res.status(404).json({
                    message: "Reply not found or you cannot edit it."
                });
            }

            res.json({
                message: "Reply updated successfully!"
            });
        }
    );
});

// DELETE YOUR OWN RECIPE REPLY

app.delete("/api/replies/:id", requireAuth, (req, res) => {
    const replyId = req.params.id;
    const userId = req.session.userId;

    if (!/^\d+$/.test(replyId)) {
        return res.status(400).json({
            message: "Invalid reply ID."
        });
    }

    db.query(
        "DELETE FROM comment_replies WHERE id = ? AND user_id = ?",
        [replyId, userId],
        (err, result) => {
            if (err) {
                console.error("Delete reply error:", err);

                return res.status(500).json({
                    message: "Could not delete reply."
                });
            }

            if (result.affectedRows === 0) {
                return res.status(404).json({
                    message: "Reply not found or you cannot delete it."
                });
            }

            res.json({
                message: "Reply deleted successfully!"
            });
        }
    );
});

// ==========================================
// RECIPE COMMENT LIKES
// ==========================================

// GET RECIPE COMMENT LIKES

app.get("/api/comments/:id/likes", (req, res) => {
    const commentId = req.params.id;
    const userId = req.session.userId || 0;

    if (!/^\d+$/.test(commentId)) {
        return res.status(400).json({
            message: "Invalid comment ID."
        });
    }

    const sql = `
        SELECT
            COUNT(*) AS likesCount,
            COALESCE(MAX(user_id = ?), 0) AS likedByUser
        FROM comment_likes
        WHERE comment_id = ?
    `;

    db.query(sql, [userId, commentId], (err, results) => {
        if (err) {
            console.error("Load likes error:", err);

            return res.status(500).json({
                message: "Could not load likes."
            });
        }

        res.json({
            likesCount: Number(results[0].likesCount),
            likedByUser: Boolean(results[0].likedByUser)
        });
    });
});

// LIKE A RECIPE COMMENT

app.post("/api/comments/:id/like", requireAuth, (req, res) => {
    const commentId = req.params.id;
    const userId = req.session.userId;

    if (!/^\d+$/.test(commentId)) {
        return res.status(400).json({
            message: "Invalid comment ID."
        });
    }

    db.query(
        "SELECT id FROM comments WHERE id = ?",
        [commentId],
        (err, comments) => {
            if (err) {
                return res.status(500).json({
                    message: "Database error."
                });
            }

            if (comments.length === 0) {
                return res.status(404).json({
                    message: "Comment not found."
                });
            }

            db.query(
                `INSERT IGNORE INTO comment_likes (comment_id, user_id)
                 VALUES (?, ?)`,
                [commentId, userId],
                likeErr => {
                    if (likeErr) {
                        console.error("Like error:", likeErr);

                        return res.status(500).json({
                            message: "Could not like comment."
                        });
                    }

                    res.json({
                        message: "Comment liked!"
                    });
                }
            );
        }
    );
});

// UNLIKE A RECIPE COMMENT

app.delete("/api/comments/:id/like", requireAuth, (req, res) => {
    const commentId = req.params.id;
    const userId = req.session.userId;

    if (!/^\d+$/.test(commentId)) {
        return res.status(400).json({
            message: "Invalid comment ID."
        });
    }

    db.query(
        "DELETE FROM comment_likes WHERE comment_id = ? AND user_id = ?",
        [commentId, userId],
        err => {
            if (err) {
                console.error("Unlike error:", err);

                return res.status(500).json({
                    message: "Could not unlike comment."
                });
            }

            res.json({
                message: "Comment unliked."
            });
        }
    );
});

// ==========================================
// NOTIFICATION ROUTES
// ==========================================

// GET MY NOTIFICATIONS

app.get("/api/notifications", requireAuth, (req, res) => {
    const userId = req.session.userId;

    const sql = `
        SELECT
            notifications.id,
            notifications.type,
            notifications.message,
            notifications.link,
            notifications.is_read,
            notifications.created_at,
            users.username AS actor_username,
            users.profile_picture AS actor_picture
        FROM notifications
        JOIN users ON notifications.actor_id = users.id
        WHERE notifications.recipient_id = ?
        ORDER BY notifications.created_at DESC
        LIMIT 50
    `;

    db.query(sql, [userId], (err, notifications) => {
        if (err) {
            console.error("Load notifications error:", err);

            return res.status(500).json({
                message: "Could not load notifications."
            });
        }

        db.query(
            `SELECT COUNT(*) AS unreadCount
             FROM notifications
             WHERE recipient_id = ? AND is_read = 0`,
            [userId],
            (countError, results) => {
                if (countError) {
                    console.error("Unread count error:", countError);

                    return res.status(500).json({
                        message: "Could not count unread notifications."
                    });
                }

                res.json({
                    notifications,
                    unreadCount: Number(results[0].unreadCount)
                });
            }
        );
    });
});

// MARK ONE NOTIFICATION AS READ

app.patch("/api/notifications/:id/read", requireAuth, (req, res) => {
    const notificationId = req.params.id;
    const userId = req.session.userId;

    if (!/^\d+$/.test(notificationId)) {
        return res.status(400).json({
            message: "Invalid notification ID."
        });
    }

    db.query(
        `UPDATE notifications
         SET is_read = 1
         WHERE id = ? AND recipient_id = ?`,
        [notificationId, userId],
        err => {
            if (err) {
                console.error("Mark notification read error:", err);

                return res.status(500).json({
                    message: "Could not update notification."
                });
            }

            res.json({
                message: "Notification marked as read."
            });
        }
    );
});

// MARK ALL NOTIFICATIONS AS READ

app.patch("/api/notifications/read-all", requireAuth, (req, res) => {
    const userId = req.session.userId;

    db.query(
        `UPDATE notifications
         SET is_read = 1
         WHERE recipient_id = ? AND is_read = 0`,
        [userId],
        err => {
            if (err) {
                console.error("Mark all read error:", err);

                return res.status(500).json({
                    message: "Could not update notifications."
                });
            }

            res.json({
                message: "All notifications marked as read."
            });
        }
    );
});

// ==========================================
// PROTECTED RECIPE ROUTES
// ==========================================

// ADD NEW RECIPE

// ADD NEW RECIPE

app.post(
    "/api/recipes",
    requireAuth,
    upload.single("recipeImage"),
    async (req, res) => {
        try {
            const {
                name,
                category,
                cooking_time,
                ingredients,
                instructions,
                video_url
            } = req.body;

            if (
                !name ||
                !category ||
                !cooking_time ||
                !ingredients ||
                !instructions
            ) {
                return res.status(400).json({
                    message: "Please complete all required recipe fields."
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    message: "Please upload a recipe image."
                });
            }

            const uploadedImage = await uploadToCloudinary(
                req.file,
                "recipenest/recipes",
                "image"
            );

            const imagePath = uploadedImage.secure_url;

            const sql = `
                INSERT INTO recipes
                (
                    user_id,
                    name,
                    category,
                    cooking_time,
                    ingredients,
                    instructions,
                    video_url,
                    image_path
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `;

            db.query(
                sql,
                [
                    req.session.userId,
                    name.trim(),
                    category,
                    cooking_time,
                    ingredients,
                    instructions,
                    video_url || "",
                    imagePath
                ],
                (err, result) => {
                    if (err) {
                        console.error("Recipe upload error:", err);

                        return res.status(500).json({
                            message: "Could not save recipe."
                        });
                    }

                    res.status(201).json({
                        message: "Recipe added successfully!",
                        id: result.insertId
                    });
                }
            );
        } catch (error) {
            console.error("Cloudinary recipe image error:", error);

            res.status(500).json({
                message: "Could not upload recipe image."
            });
        }
    }
);

// EDIT RECIPE

// EDIT RECIPE

app.put(
    "/api/recipes/:id",
    requireAuth,
    upload.single("recipeImage"),
    async (req, res) => {
        try {
            const {
                name,
                category,
                cooking_time,
                ingredients,
                instructions,
                video_url
            } = req.body;

            const recipeId = req.params.id;
            const userId = req.session.userId;

            db.query(
                "SELECT image_path FROM recipes WHERE id = ? AND user_id = ?",
                [recipeId, userId],
                async (err, results) => {
                    if (err) {
                        console.error(err);

                        return res.status(500).json({
                            message: "Database error."
                        });
                    }

                    if (results.length === 0) {
                        return res.status(404).json({
                            message: "Recipe not found or you do not have permission to edit it."
                        });
                    }

                    try {
                        const oldImage = results[0].image_path;

                        const newImage = req.file
                            ? (
                                await uploadToCloudinary(
                                    req.file,
                                    "recipenest/recipes",
                                    "image"
                                )
                            ).secure_url
                            : oldImage;

                        const sql = `
                            UPDATE recipes
                            SET
                                name = ?,
                                category = ?,
                                cooking_time = ?,
                                ingredients = ?,
                                instructions = ?,
                                video_url = ?,
                                image_path = ?
                            WHERE id = ? AND user_id = ?
                        `;

                        db.query(
                            sql,
                            [
                                name,
                                category,
                                cooking_time,
                                ingredients,
                                instructions,
                                video_url || "",
                                newImage,
                                recipeId,
                                userId
                            ],
                            updateErr => {
                                if (updateErr) {
                                    console.error(updateErr);

                                    return res.status(500).json({
                                        message: "Could not update recipe."
                                    });
                                }

                                res.json({
                                    message: "Recipe updated successfully!"
                                });
                            }
                        );
                    } catch (uploadError) {
                        console.error("Recipe image update error:", uploadError);

                        res.status(500).json({
                            message: "Could not upload the new recipe image."
                        });
                    }
                }
            );
        } catch (error) {
            console.error("Recipe update error:", error);

            res.status(500).json({
                message: "Could not update recipe."
            });
        }
    }
);

// DELETE RECIPE

app.delete("/api/recipes/:id", requireAuth, (req, res) => {
    const recipeId = req.params.id;
    const userId = req.session.userId;

    db.query(
        "SELECT image_path FROM recipes WHERE id = ? AND user_id = ?",
        [recipeId, userId],
        (err, results) => {
            if (err) {
                console.error(err);

                return res.status(500).json({
                    message: "Database error."
                });
            }

            if (results.length === 0) {
                return res.status(404).json({
                    message: "Recipe not found or you do not have permission to delete it."
                });
            }

            const imagePath = results[0].image_path;

            db.query(
                "DELETE FROM recipes WHERE id = ? AND user_id = ?",
                [recipeId, userId],
                (deleteErr, result) => {
                    if (deleteErr) {
                        console.error(deleteErr);

                        return res.status(500).json({
                            message: "Could not delete recipe."
                        });
                    }

                    if (result.affectedRows === 0) {
                        return res.status(404).json({
                            message: "Recipe not found."
                        });
                    }

                    if (imagePath) {
                        const imageFile = path.join(
                            __dirname,
                            "public",
                            imagePath.replace(/^\/+/, "")
                        );

                        fs.unlink(imageFile, () => {});
                    }

                    res.json({
                        message: "Recipe deleted successfully!"
                    });
                }
            );
        }
    );
});

// ==========================================
// USER AUTHENTICATION
// ==========================================

// REGISTER

app.post("/api/auth/register", async (req, res) => {
    const { username, email, password } = req.body;

    if (!username || !email || !password) {
        return res.status(400).json({
            message: "Please complete all fields."
        });
    }

    if (password.length < 8) {
        return res.status(400).json({
            message: "Password must be at least 8 characters."
        });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 12);

        db.query(
            "INSERT INTO users (username, email, password) VALUES (?, ?, ?)",
            [
                username.trim(),
                email.trim().toLowerCase(),
                hashedPassword
            ],
            (err, result) => {
                if (err) {
                    if (err.code === "ER_DUP_ENTRY") {
                        return res.status(409).json({
                            message: "This email is already registered."
                        });
                    }

                    console.error(err);

                    return res.status(500).json({
                        message: "Registration failed."
                    });
                }

                req.session.userId = result.insertId;
                req.session.username = username.trim();

                res.status(201).json({
                    message: "Account created successfully!",
                    username: username.trim()
                });
            }
        );
    } catch (error) {
        console.error(error);

        res.status(500).json({
            message: "Something went wrong."
        });
    }
});

// LOGIN

app.post("/api/auth/login", (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).json({
            message: "Enter your email and password."
        });
    }

    db.query(
        "SELECT * FROM users WHERE email = ?",
        [email.trim().toLowerCase()],
        async (err, results) => {
            if (err) {
                console.error(err);

                return res.status(500).json({
                    message: "Login failed."
                });
            }

            if (results.length === 0) {
                return res.status(401).json({
                    message: "Invalid email or password."
                });
            }

            const user = results[0];

            try {
                const passwordMatch = await bcrypt.compare(
                    password,
                    user.password
                );

                if (!passwordMatch) {
                    return res.status(401).json({
                        message: "Invalid email or password."
                    });
                }

                req.session.userId = user.id;
                req.session.username = user.username;

                res.json({
                    message: "Login successful!",
                    username: user.username
                });
            } catch (error) {
                console.error(error);

                res.status(500).json({
                    message: "Login failed."
                });
            }
        }
    );
});

// CHECK LOGGED-IN USER

app.get("/api/auth/me", (req, res) => {
    if (!req.session.userId) {
        return res.status(401).json({
            message: "Not logged in."
        });
    }

    res.json({
        id: req.session.userId,
        username: req.session.username
    });
});

// LOGOUT

app.post("/api/auth/logout", (req, res) => {
    req.session.destroy(err => {
        if (err) {
            return res.status(500).json({
                message: "Could not log out."
            });
        }

        res.clearCookie("connect.sid");

        res.json({
            message: "Logged out successfully."
        });
    });
});

// ==========================================
// USER PROFILE ROUTES
// ==========================================

// GET MY PROFILE

// GET MY PROFILE

app.get("/api/profile", requireAuth, (req, res) => {
    const userId = req.session.userId;

    const userSQL = `
        SELECT
            id,
            username,
            email,
            bio,
            profile_picture,
            cover_photo,
            created_at
        FROM users
        WHERE id = ?
    `;

    db.query(userSQL, [userId], (userError, userResults) => {
        if (userError) {
            console.error("Profile error:", userError);

            return res.status(500).json({
                message: "Could not load your profile."
            });
        }

        if (userResults.length === 0) {
            return res.status(404).json({
                message: "User account not found."
            });
        }

        const recipeSQL = `
            SELECT
                recipes.*,
                users.id AS uploader_id,
                users.username AS uploader_name,
                users.profile_picture AS uploader_picture
            FROM recipes
            LEFT JOIN users ON recipes.user_id = users.id
            WHERE recipes.user_id = ?
            ORDER BY recipes.created_at DESC
        `;

        db.query(recipeSQL, [userId], (recipeError, recipes) => {
            if (recipeError) {
                console.error("User recipes error:", recipeError);

                return res.status(500).json({
                    message: "Could not load your recipes."
                });
            }

            const friendsSQL = `
                SELECT COUNT(DISTINCT
                    CASE
                        WHEN requester_id = ? THEN recipient_id
                        ELSE requester_id
                    END
                ) AS totalFriends
                FROM friend_requests
                WHERE status = 'accepted'
                AND (
                    requester_id = ?
                    OR recipient_id = ?
                )
            `;

            db.query(
                friendsSQL,
                [userId, userId, userId],
                (friendsError, friendsResults) => {
                    if (friendsError) {
                        console.error(
                            "My profile friend count error:",
                            friendsError
                        );

                        return res.status(500).json({
                            message: "Could not load your friends."
                        });
                    }

                    res.json({
                        user: userResults[0],
                        recipes,
                        totalRecipes: recipes.length,
                        totalFriends: Number(
                            friendsResults[0].totalFriends || 0
                        )
                    });
                }
            );
        });
    });
});

// UPDATE MY PROFILE

// UPDATE MY PROFILE

app.post(
    "/api/profile/update",
    requireAuth,
    upload.fields([
        { name: "profilePicture", maxCount: 1 },
        { name: "coverPhoto", maxCount: 1 }
    ]),
    async (req, res) => {
        try {
            const userId = req.session.userId;
            const { bio } = req.body;

            const profileFile = req.files?.profilePicture?.[0];
            const coverFile = req.files?.coverPhoto?.[0];

            const [profileResult, coverResult] = await Promise.all([
                profileFile
                    ? uploadToCloudinary(
                        profileFile,
                        "recipenest/profiles",
                        "image"
                    )
                    : Promise.resolve(null),

                coverFile
                    ? uploadToCloudinary(
                        coverFile,
                        "recipenest/covers",
                        "image"
                    )
                    : Promise.resolve(null)
            ]);

            const profilePicture = profileResult?.secure_url || null;
            const coverPhoto = coverResult?.secure_url || null;

            const updates = [];
            const values = [];

            if (bio !== undefined) {
                updates.push("bio = ?");
                values.push(bio.trim().slice(0, 300));
            }

            if (profilePicture) {
                updates.push("profile_picture = ?");
                values.push(profilePicture);
            }

            if (coverPhoto) {
                updates.push("cover_photo = ?");
                values.push(coverPhoto);
            }

            if (updates.length === 0) {
                return res.status(400).json({
                    message: "There are no profile changes to save."
                });
            }

            values.push(userId);

            const sql = `
                UPDATE users
                SET ${updates.join(", ")}
                WHERE id = ?
            `;

            db.query(sql, values, err => {
                if (err) {
                    console.error("Profile update error:", err);

                    return res.status(500).json({
                        message: "Could not update your profile."
                    });
                }

                res.json({
                    message: "Your profile has been updated successfully!"
                });
            });
        } catch (error) {
            console.error("Cloudinary profile upload error:", error);

            res.status(500).json({
                message: "Could not upload your profile images."
            });
        }
    }
);
// ==========================================
// RECIPENEST FRIENDS & CREATOR DISCOVERY
// ==========================================


// SEARCH FOR OTHER CREATORS

app.get("/api/users/search", requireAuth, (req, res) => {
    const userId = req.session.userId;
    const search = (req.query.q || "").trim();

    if (search.length < 2) {
        return res.json([]);
    }

    const searchTerm = `%${search}%`;

    const sql = `
        SELECT
            u.id,
            u.username,
            u.bio,
            u.profile_picture,

            (
                SELECT COUNT(*)
                FROM friend_requests f
                WHERE f.status = 'accepted'
                AND (
                    f.requester_id = u.id
                    OR f.recipient_id = u.id
                )
            ) AS friend_count,

            CASE
                WHEN fr.status = 'accepted' THEN 'friends'
                WHEN fr.status = 'pending'
                    AND fr.requester_id = ? THEN 'request_sent'
                WHEN fr.status = 'pending'
                    AND fr.recipient_id = ? THEN 'request_received'
                ELSE 'none'
            END AS friendship_status

        FROM users u

        LEFT JOIN friend_requests fr
            ON (
                (fr.requester_id = ? AND fr.recipient_id = u.id)
                OR
                (fr.requester_id = u.id AND fr.recipient_id = ?)
            )

        WHERE u.id != ?
        AND u.username LIKE ?

        ORDER BY u.username ASC
        LIMIT 30
    `;

    db.query(
        sql,
        [
            userId,
            userId,
            userId,
            userId,
            userId,
            searchTerm
        ],
        (err, results) => {
            if (err) {
                console.error("Creator search error:", err);

                return res.status(500).json({
                    message: "Could not search for creators."
                });
            }

            res.json(results);
        }
    );
});


// SEND A FRIEND REQUEST

app.post("/api/friends/request/:userId", requireAuth, (req, res) => {
    const requesterId = Number(req.session.userId);
    const recipientId = Number(req.params.userId);

    if (!Number.isInteger(recipientId) || recipientId <= 0) {
        return res.status(400).json({
            message: "Invalid user ID."
        });
    }

    if (requesterId === recipientId) {
        return res.status(400).json({
            message: "You cannot send yourself a friend request."
        });
    }

    db.query(
        "SELECT id FROM users WHERE id = ?",
        [recipientId],
        (userError, users) => {
            if (userError) {
                console.error(userError);

                return res.status(500).json({
                    message: "Could not find this user."
                });
            }

            if (users.length === 0) {
                return res.status(404).json({
                    message: "This user does not exist."
                });
            }

            const checkSQL = `
                SELECT *
                FROM friend_requests
                WHERE
                    (requester_id = ? AND recipient_id = ?)
                    OR
                    (requester_id = ? AND recipient_id = ?)
                LIMIT 1
            `;

            db.query(
                checkSQL,
                [
                    requesterId,
                    recipientId,
                    recipientId,
                    requesterId
                ],
                (checkError, existing) => {
                    if (checkError) {
                        console.error(checkError);

                        return res.status(500).json({
                            message: "Could not check friendship status."
                        });
                    }

                    if (existing.length > 0) {
                        const request = existing[0];

                        if (request.status === "accepted") {
                            return res.status(409).json({
                                message: "You are already friends."
                            });
                        }

                        if (request.status === "pending") {
                            if (
                                Number(request.requester_id) === requesterId
                            ) {
                                return res.status(409).json({
                                    message: "You have already sent this person a friend request."
                                });
                            }

                            return res.status(409).json({
                                message: "This person has already sent you a friend request. Check your incoming requests."
                            });
                        }

                        // Allow a declined request to be sent again.
                        db.query(
                            `UPDATE friend_requests
                             SET requester_id = ?,
                                 recipient_id = ?,
                                 status = 'pending'
                             WHERE id = ?`,
                            [requesterId, recipientId, request.id],
                            updateError => {
                                if (updateError) {
                                    console.error(updateError);

                                    return res.status(500).json({
                                        message: "Could not resend friend request."
                                    });
                                }

                                createNotification(
                                    recipientId,
                                    requesterId,
                                    "friend_request",
                                    "sent you a friend request.",
                                    "friends.html?tab=requests"
                                );

                                res.json({
                                    message: "Friend request sent!",
                                    status: "request_sent"
                                });
                            }
                        );

                        return;
                    }

                    db.query(
                        `INSERT INTO friend_requests
                         (requester_id, recipient_id, status)
                         VALUES (?, ?, 'pending')`,
                        [requesterId, recipientId],
                        insertError => {
                            if (insertError) {
                                console.error(insertError);

                                return res.status(500).json({
                                    message: "Could not send friend request."
                                });
                            }

                            createNotification(
                                recipientId,
                                requesterId,
                                "friend_request",
                                "sent you a friend request.",
                                "friends.html?tab=requests"
                            );

                            res.status(201).json({
                                message: "Friend request sent!",
                                status: "request_sent"
                            });
                        }
                    );
                }
            );
        }
    );
});

// GET INCOMING FRIEND REQUESTS

app.get("/api/friends/requests", requireAuth, (req, res) => {
    const userId = req.session.userId;

    const sql = `
        SELECT
            fr.id AS request_id,
            fr.created_at,
            u.id AS user_id,
            u.username,
            u.profile_picture,
            u.bio
        FROM friend_requests fr
        JOIN users u ON u.id = fr.requester_id
        WHERE fr.recipient_id = ?
        AND fr.status = 'pending'
        ORDER BY fr.created_at DESC
    `;

    db.query(sql, [userId], (err, results) => {
        if (err) {
            console.error("Incoming requests error:", err);

            return res.status(500).json({
                message: "Could not load friend requests."
            });
        }

        res.json(results);
    });
});


// GET SENT FRIEND REQUESTS

app.get("/api/friends/sent", requireAuth, (req, res) => {
    const userId = req.session.userId;

    const sql = `
        SELECT
            fr.id AS request_id,
            fr.created_at,
            u.id AS user_id,
            u.username,
            u.profile_picture
        FROM friend_requests fr
        JOIN users u ON u.id = fr.recipient_id
        WHERE fr.requester_id = ?
        AND fr.status = 'pending'
        ORDER BY fr.created_at DESC
    `;

    db.query(sql, [userId], (err, results) => {
        if (err) {
            console.error("Sent requests error:", err);

            return res.status(500).json({
                message: "Could not load sent requests."
            });
        }

        res.json(results);
    });
});


// ACCEPT A FRIEND REQUEST

app.post(
    "/api/friends/requests/:requestId/accept",
    requireAuth,
    (req, res) => {
        const requestId = req.params.requestId;
        const userId = req.session.userId;

        if (!/^\d+$/.test(requestId)) {
            return res.status(400).json({
                message: "Invalid request ID."
            });
        }

        db.query(
            `SELECT requester_id
             FROM friend_requests
             WHERE id = ?
             AND recipient_id = ?
             AND status = 'pending'`,
            [requestId, userId],
            (err, requests) => {
                if (err) {
                    console.error(err);

                    return res.status(500).json({
                        message: "Could not find friend request."
                    });
                }

                if (requests.length === 0) {
                    return res.status(404).json({
                        message: "Friend request not found."
                    });
                }

                const requesterId = requests[0].requester_id;

                db.query(
                    `UPDATE friend_requests
                     SET status = 'accepted'
                     WHERE id = ?
                     AND recipient_id = ?
                     AND status = 'pending'`,
                    [requestId, userId],
                    (updateError, result) => {
                        if (updateError) {
                            console.error(updateError);

                            return res.status(500).json({
                                message: "Could not accept friend request."
                            });
                        }

                        if (result.affectedRows === 0) {
                            return res.status(409).json({
                                message: "This request has already been handled."
                            });
                        }

                        createNotification(
                            requesterId,
                            userId,
                            "friend_accepted",
                            "accepted your friend request.",
                            "friends.html"
                        );

                        res.json({
                            message: "Friend request accepted!",
                            status: "friends"
                        });
                    }
                );
            }
        );
    }
);


// DECLINE A FRIEND REQUEST

app.post(
    "/api/friends/requests/:requestId/decline",
    requireAuth,
    (req, res) => {
        const requestId = req.params.requestId;
        const userId = req.session.userId;

        if (!/^\d+$/.test(requestId)) {
            return res.status(400).json({
                message: "Invalid request ID."
            });
        }

        db.query(
            `UPDATE friend_requests
             SET status = 'declined'
             WHERE id = ?
             AND recipient_id = ?
             AND status = 'pending'`,
            [requestId, userId],
            (err, result) => {
                if (err) {
                    console.error("Decline request error:", err);

                    return res.status(500).json({
                        message: "Could not decline friend request."
                    });
                }

                if (result.affectedRows === 0) {
                    return res.status(404).json({
                        message: "Friend request not found."
                    });
                }

                res.json({
                    message: "Friend request declined."
                });
            }
        );
    }
);


// GET MY FRIENDS

app.get("/api/friends", requireAuth, (req, res) => {
    const userId = req.session.userId;

    const sql = `
        SELECT
            u.id,
            u.username,
            u.bio,
            u.profile_picture,
            fr.created_at AS friendship_date
        FROM friend_requests fr
        JOIN users u
            ON u.id = CASE
                WHEN fr.requester_id = ? THEN fr.recipient_id
                ELSE fr.requester_id
            END
        WHERE
            (fr.requester_id = ? OR fr.recipient_id = ?)
            AND fr.status = 'accepted'
        ORDER BY u.username ASC
    `;

    db.query(
        sql,
        [userId, userId, userId],
        (err, results) => {
            if (err) {
                console.error("Load friends error:", err);

                return res.status(500).json({
                    message: "Could not load your friends."
                });
            }

            res.json({
                friends: results,
                totalFriends: results.length
            });
        }
    );
});


// REMOVE A FRIEND

app.delete("/api/friends/:userId", requireAuth, (req, res) => {
    const userId = Number(req.session.userId);
    const friendId = Number(req.params.userId);

    if (!Number.isInteger(friendId) || friendId <= 0) {
        return res.status(400).json({
            message: "Invalid user ID."
        });
    }

    if (userId === friendId) {
        return res.status(400).json({
            message: "Invalid friendship."
        });
    }

    const sql = `
        DELETE FROM friend_requests
        WHERE status = 'accepted'
        AND (
            (requester_id = ? AND recipient_id = ?)
            OR
            (requester_id = ? AND recipient_id = ?)
        )
    `;

    db.query(
        sql,
        [userId, friendId, friendId, userId],
        (err, result) => {
            if (err) {
                console.error("Remove friend error:", err);

                return res.status(500).json({
                    message: "Could not remove friend."
                });
            }

            if (result.affectedRows === 0) {
                return res.status(404).json({
                    message: "Friendship not found."
                });
            }

            res.json({
                message: "Friend removed successfully."
            });
        }
    );
});


// GET MUTUAL FRIEND COUNT WITH ANOTHER USER

app.get("/api/friends/mutual/:userId", requireAuth, (req, res) => {
    const currentUserId = Number(req.session.userId);
    const otherUserId = Number(req.params.userId);

    if (!Number.isInteger(otherUserId) || otherUserId <= 0) {
        return res.status(400).json({
            message: "Invalid user ID."
        });
    }

    if (currentUserId === otherUserId) {
        return res.json({
            mutualFriends: 0
        });
    }

    const sql = `
        SELECT COUNT(*) AS mutualFriends
        FROM (
            SELECT
                CASE
                    WHEN requester_id = ? THEN recipient_id
                    ELSE requester_id
                END AS friend_id
            FROM friend_requests
            WHERE status = 'accepted'
            AND (requester_id = ? OR recipient_id = ?)
        ) mine

        INNER JOIN (
            SELECT
                CASE
                    WHEN requester_id = ? THEN recipient_id
                    ELSE requester_id
                END AS friend_id
            FROM friend_requests
            WHERE status = 'accepted'
            AND (requester_id = ? OR recipient_id = ?)
        ) theirs ON mine.friend_id = theirs.friend_id

        WHERE mine.friend_id != ?
        AND theirs.friend_id != ?
    `;

    db.query(
        sql,
        [
            currentUserId,
            currentUserId,
            currentUserId,
            otherUserId,
            otherUserId,
            otherUserId,
            otherUserId,
            currentUserId
        ],
        (err, results) => {
            if (err) {
                console.error("Mutual friends error:", err);

                return res.status(500).json({
                    message: "Could not load mutual friends."
                });
            }

            res.json({
                mutualFriends: Number(results[0].mutualFriends)
            });
        }
    );
});


// GET RECIPES SHARED BY MY FRIENDS

app.get("/api/friends/feed", requireAuth, (req, res) => {
    const userId = req.session.userId;

    const sql = `
        SELECT
            recipes.*,
            users.id AS uploader_id,
            users.username AS uploader_name,
            users.profile_picture AS uploader_picture
        FROM recipes

        JOIN friend_requests fr
            ON fr.status = 'accepted'
            AND (
                (fr.requester_id = ? AND fr.recipient_id = recipes.user_id)
                OR
                (fr.recipient_id = ? AND fr.requester_id = recipes.user_id)
            )

        JOIN users ON recipes.user_id = users.id

        ORDER BY recipes.created_at DESC
        LIMIT 50
    `;

    db.query(sql, [userId, userId], (err, results) => {
        if (err) {
            console.error("Friends feed error:", err);

            return res.status(500).json({
                message: "Could not load your friends' recipes."
            });
        }

        res.json(results);
    });
});


// VIEW ANOTHER USER'S PUBLIC PROFILE


// VIEW ANOTHER USER'S PUBLIC PROFILE

// VIEW ANOTHER USER'S PUBLIC PROFILE

app.get("/api/users/:id", (req, res) => {
    const userId = req.params.id;

    if (!/^\d+$/.test(userId)) {
        return res.status(400).json({
            message: "Invalid user ID."
        });
    }

    const userSQL = `
        SELECT
            id,
            username,
            bio,
            profile_picture,
            cover_photo,
            created_at
        FROM users
        WHERE id = ?
    `;

    db.query(userSQL, [userId], (userError, userResults) => {
        if (userError) {
            console.error("Public profile error:", userError);

            return res.status(500).json({
                message: "Could not load this profile."
            });
        }

        if (userResults.length === 0) {
            return res.status(404).json({
                message: "This user does not exist."
            });
        }

        const visitorId = req.session.userId;
        const profileOwnerId = Number(userId);

        // RECORD A PROFILE VISIT

        if (
            visitorId &&
            Number(visitorId) !== profileOwnerId
        ) {
            db.query(
                `SELECT id
                 FROM notifications
                 WHERE recipient_id = ?
                 AND actor_id = ?
                 AND type = 'profile_visit'
                 AND DATE(created_at) = CURDATE()
                 LIMIT 1`,
                [profileOwnerId, visitorId],
                (visitError, existingVisits) => {
                    if (visitError) {
                        console.error(
                            "Profile visit check error:",
                            visitError
                        );

                        return;
                    }

                    if (existingVisits.length === 0) {
                        createNotification(
                            profileOwnerId,
                            visitorId,
                            "profile_visit",
                            "visited your profile.",
                            `user-profile.html?id=${visitorId}`
                        );
                    }
                }
            );
        }

        // LOAD USER RECIPES

        const recipeSQL = `
            SELECT
                recipes.*,
                users.id AS uploader_id,
                users.username AS uploader_name,
                users.profile_picture AS uploader_picture
            FROM recipes
            LEFT JOIN users ON recipes.user_id = users.id
            WHERE recipes.user_id = ?
            ORDER BY recipes.created_at DESC
        `;

        db.query(recipeSQL, [userId], (recipeError, recipes) => {
            if (recipeError) {
                console.error(
                    "Public user recipes error:",
                    recipeError
                );

                return res.status(500).json({
                    message: "Could not load this user's recipes."
                });
            }

            // COUNT ACCEPTED FRIENDSHIPS

            const friendsSQL = `
                SELECT COUNT(DISTINCT
                    CASE
                        WHEN requester_id = ? THEN recipient_id
                        ELSE requester_id
                    END
                ) AS totalFriends
                FROM friend_requests
                WHERE status = 'accepted'
                AND (
                    requester_id = ?
                    OR recipient_id = ?
                )
            `;

            db.query(
                friendsSQL,
                [profileOwnerId, profileOwnerId, profileOwnerId],
                (friendsError, friendsResults) => {
                    if (friendsError) {
                        console.error(
                            "Public profile friend count error:",
                            friendsError
                        );

                        return res.status(500).json({
                            message: "Could not load this user's friends."
                        });
                    }

                    res.json({
                        user: userResults[0],
                        recipes,
                        totalRecipes: recipes.length,
                        totalFriends: Number(
                            friendsResults[0].totalFriends || 0
                        )
                    });
                }
            );
        });
    });
});
// ==========================================
// REEL API ROUTES
// ==========================================

// GET ALL REELS

app.get("/api/reels", (req, res) => {
    const currentUserId = req.session.userId || 0;
    const search = (req.query.q || "").trim().slice(0, 100);
    const searchTerm = `%${search}%`;

    // Search Reel captions and creator usernames when a search term is supplied.
    // Existing Reel records and database tables remain unchanged.
    const sql = `
        SELECT
            r.*,
            u.id AS uploader_id,
            u.username AS username,
            u.profile_picture AS uploader_picture,

            (
                SELECT COUNT(*)
                FROM reel_likes rl
                WHERE rl.reel_id = r.id
            ) AS likes_count,

            (
                SELECT COUNT(*)
                FROM reel_likes rl
                WHERE rl.reel_id = r.id
                AND rl.user_id = ?
            ) AS liked_by_me

        FROM reels r
        LEFT JOIN users u ON r.user_id = u.id
        WHERE (? = '' OR r.caption LIKE ? OR u.username LIKE ?)
        ORDER BY r.created_at DESC
    `;

    db.query(
        sql,
        [currentUserId, search, searchTerm, searchTerm],
        (err, results) => {
            if (err) {
                console.error("Error fetching reels:", err);

                return res.status(500).json({
                    message: "Could not load reels."
                });
            }

            res.json(results);
        }
    );
});

// UPLOAD A REEL

// UPLOAD A REEL

app.post(
    "/api/reels",
    requireAuth,
    videoUpload.single("reelVideo"),
    async (req, res) => {
        try {
            const caption = (req.body.caption || "").trim();

            if (!req.file) {
                return res.status(400).json({
                    message: "Please select a video."
                });
            }

            const uploadedVideo = await uploadToCloudinary(
                req.file,
                "recipenest/reels",
                "video"
            );

            const videoPath = uploadedVideo.secure_url;

            const sql = `
                INSERT INTO reels (user_id, caption, video_path)
                VALUES (?, ?, ?)
            `;

            db.query(
                sql,
                [req.session.userId, caption, videoPath],
                (err, result) => {
                    if (err) {
                        console.error("Reel upload error:", err);

                        return res.status(500).json({
                            message: "Could not save your Reel."
                        });
                    }

                    res.status(201).json({
                        message: "Reel uploaded successfully!",
                        reelId: result.insertId,
                        videoPath
                    });
                }
            );
        } catch (error) {
            console.error("Cloudinary reel upload error:", error);

            res.status(500).json({
                message: "Could not upload your Reel."
            });
        }
    }
);
// LIKE A REEL
// Notify the Reel owner only when a new like is inserted.

app.post("/api/reels/:id/like", requireAuth, (req, res) => {
    const reelId = req.params.id;
    const userId = req.session.userId;

    if (!/^\d+$/.test(reelId)) {
        return res.status(400).json({
            message: "Invalid Reel ID."
        });
    }

    db.query(
        "SELECT id, user_id FROM reels WHERE id = ?",
        [reelId],
        (err, reels) => {
            if (err) {
                console.error("Find Reel error:", err);

                return res.status(500).json({
                    message: "Could not find Reel."
                });
            }

            if (reels.length === 0) {
                return res.status(404).json({
                    message: "Reel not found."
                });
            }

            db.query(
                `INSERT IGNORE INTO reel_likes (reel_id, user_id)
                 VALUES (?, ?)`,
                [reelId, userId],
                (likeErr, result) => {
                    if (likeErr) {
                        console.error("Reel like error:", likeErr);

                        return res.status(500).json({
                            message: "Could not like Reel."
                        });
                    }

                    if (result.affectedRows > 0) {
                        createNotification(
                            reels[0].user_id,
                            userId,
                            "reel_like",
                            "liked your Reel.",
                            `reels.html#reel-${reelId}`
                        );
                    }

                    res.json({
                        message: "Reel liked!"
                    });
                }
            );
        }
    );
});

// UNLIKE A REEL

app.delete("/api/reels/:id/like", requireAuth, (req, res) => {
    const reelId = req.params.id;

    if (!/^\d+$/.test(reelId)) {
        return res.status(400).json({
            message: "Invalid Reel ID."
        });
    }

    db.query(
        "DELETE FROM reel_likes WHERE reel_id = ? AND user_id = ?",
        [reelId, req.session.userId],
        err => {
            if (err) {
                console.error("Reel unlike error:", err);

                return res.status(500).json({
                    message: "Could not unlike Reel."
                });
            }

            res.json({
                message: "Reel unliked."
            });
        }
    );
});

// GET COMMENTS AND REPLIES ON A REEL
// Returns comments and replies as a flat list.
// parent_comment_id identifies which comment a reply belongs to.

app.get("/api/reels/:id/comments", (req, res) => {
    const reelId = req.params.id;
    const currentUserId = req.session.userId || 0;

    if (!/^\d+$/.test(reelId)) {
        return res.status(400).json({
            message: "Invalid Reel ID."
        });
    }

    const sql = `
        SELECT
            rc.id,
            rc.reel_id,
            rc.user_id,
            rc.parent_comment_id,
            rc.comment,
            rc.created_at,
            rc.updated_at,

            u.username,
            u.profile_picture,

            (
                SELECT COUNT(*)
                FROM reel_comment_likes rcl
                WHERE rcl.comment_id = rc.id
            ) AS likes_count,

            (
                SELECT COUNT(*)
                FROM reel_comment_likes rcl
                WHERE rcl.comment_id = rc.id
                AND rcl.user_id = ?
            ) AS liked_by_me

        FROM reel_comments rc
        LEFT JOIN users u ON rc.user_id = u.id
        WHERE rc.reel_id = ?
        ORDER BY
            COALESCE(rc.parent_comment_id, rc.id) ASC,
            rc.parent_comment_id IS NOT NULL ASC,
            rc.created_at ASC
    `;

    db.query(sql, [currentUserId, reelId], (err, results) => {
        if (err) {
            console.error("Load Reel comments error:", err);

            return res.status(500).json({
                message: "Could not load comments."
            });
        }

        res.json(results);
    });
});

// ADD A TOP-LEVEL COMMENT TO A REEL

app.post("/api/reels/:id/comments", requireAuth, (req, res) => {
    const reelId = req.params.id;
    const userId = req.session.userId;
    const comment = (req.body.comment || "").trim();

    if (!/^\d+$/.test(reelId)) {
        return res.status(400).json({
            message: "Invalid Reel ID."
        });
    }

    if (!comment || comment.length > 2000) {
        return res.status(400).json({
            message: "Comment must contain 1–2000 characters."
        });
    }

    db.query(
        "SELECT id, user_id FROM reels WHERE id = ?",
        [reelId],
        (err, reels) => {
            if (err) {
                console.error("Find Reel error:", err);

                return res.status(500).json({
                    message: "Could not find Reel."
                });
            }

            if (reels.length === 0) {
                return res.status(404).json({
                    message: "Reel not found."
                });
            }

            const reelOwnerId = reels[0].user_id;

            const sql = `
                INSERT INTO reel_comments
                (reel_id, user_id, parent_comment_id, comment)
                VALUES (?, ?, NULL, ?)
            `;

            db.query(
                sql,
                [reelId, userId, comment],
                (insertErr, result) => {
                    if (insertErr) {
                        console.error("Reel comment error:", insertErr);

                        return res.status(500).json({
                            message: "Could not add comment."
                        });
                    }

                    const commentId = result.insertId;

                    createNotification(
                        reelOwnerId,
                        userId,
                        "reel_comment",
                        "commented on your Reel.",
                        `reels.html#reel-${reelId}`
                    );

                    res.status(201).json({
                        message: "Comment added!",
                        commentId
                    });
                }
            );
        }
    );
});

// REPLY TO A REEL COMMENT
// Replies are attached to the original top-level comment.
// Replying to an existing reply keeps the same parent thread.

app.post(
    "/api/reel-comments/:id/replies",
    requireAuth,
    (req, res) => {
        const commentId = req.params.id;
        const userId = req.session.userId;
        const reply = (req.body.reply || "").trim();

        if (!/^\d+$/.test(commentId)) {
            return res.status(400).json({
                message: "Invalid comment ID."
            });
        }

        if (!reply || reply.length > 2000) {
            return res.status(400).json({
                message: "Reply must contain 1–2000 characters."
            });
        }

        const sql = `
            SELECT
                child.id,
                child.reel_id,
                child.user_id,
                child.parent_comment_id,
                root.user_id AS original_comment_owner,
                reels.user_id AS reel_owner
            FROM reel_comments child
            JOIN reels ON child.reel_id = reels.id
            LEFT JOIN reel_comments root
                ON root.id = COALESCE(
                    child.parent_comment_id,
                    child.id
                )
            WHERE child.id = ?
        `;

        db.query(sql, [commentId], (err, comments) => {
            if (err) {
                console.error("Find Reel comment error:", err);

                return res.status(500).json({
                    message: "Could not find comment."
                });
            }

            if (comments.length === 0) {
                return res.status(404).json({
                    message: "Comment not found."
                });
            }

            const original = comments[0];
            const parentId = original.parent_comment_id || original.id;

            const insertSQL = `
                INSERT INTO reel_comments
                (reel_id, user_id, parent_comment_id, comment)
                VALUES (?, ?, ?, ?)
            `;

            db.query(
                insertSQL,
                [original.reel_id, userId, parentId, reply],
                (insertErr, result) => {
                    if (insertErr) {
                        console.error("Reel reply error:", insertErr);

                        return res.status(500).json({
                            message: "Could not post reply."
                        });
                    }

                    const link =
                        `reels.html#reel-${original.reel_id}`;

                    // Notify the original comment author.
                    createNotification(
                        original.original_comment_owner,
                        userId,
                        "reel_reply",
                        "replied to your comment on a Reel.",
                        link
                    );

                    // Notify the Reel owner too, if different
                    // from the original comment author.
                    if (
                        Number(original.reel_owner) !==
                        Number(original.original_comment_owner)
                    ) {
                        createNotification(
                            original.reel_owner,
                            userId,
                            "reel_reply",
                            "replied to a comment on your Reel.",
                            link
                        );
                    }

                    res.status(201).json({
                        message: "Reply posted successfully!",
                        replyId: result.insertId,
                        parentCommentId: parentId
                    });
                }
            );
        });
    }
);

// LIKE A REEL COMMENT OR REPLY
// The same endpoint works for both because both are stored
// in the reel_comments table.

app.post(
    "/api/reel-comments/:id/like",
    requireAuth,
    (req, res) => {
        const commentId = req.params.id;
        const userId = req.session.userId;

        if (!/^\d+$/.test(commentId)) {
            return res.status(400).json({
                message: "Invalid comment ID."
            });
        }

        db.query(
            "SELECT id, user_id, reel_id FROM reel_comments WHERE id = ?",
            [commentId],
            (err, comments) => {
                if (err) {
                    console.error("Find Reel comment error:", err);

                    return res.status(500).json({
                        message: "Could not find comment."
                    });
                }

                if (comments.length === 0) {
                    return res.status(404).json({
                        message: "Comment not found."
                    });
                }

                const commentOwnerId = comments[0].user_id;

                db.query(
                    `INSERT IGNORE INTO reel_comment_likes
                     (comment_id, user_id)
                     VALUES (?, ?)`,
                    [commentId, userId],
                    (likeErr, result) => {
                        if (likeErr) {
                            console.error(
                                "Reel comment like error:",
                                likeErr
                            );

                            return res.status(500).json({
                                message: "Could not like comment."
                            });
                        }

                        // Only notify when a new like was added.
                        if (result.affectedRows > 0) {
                            createNotification(
                                commentOwnerId,
                                userId,
                                "reel_comment_like",
                                "liked your comment on a Reel.",
                                `reels.html#reel-${comments[0].reel_id}`
                            );
                        }

                        res.json({
                            message: "Comment liked!"
                        });
                    }
                );
            }
        );
    }
);

// UNLIKE A REEL COMMENT OR REPLY

app.delete(
    "/api/reel-comments/:id/like",
    requireAuth,
    (req, res) => {
        const commentId = req.params.id;
        const userId = req.session.userId;

        if (!/^\d+$/.test(commentId)) {
            return res.status(400).json({
                message: "Invalid comment ID."
            });
        }

        db.query(
            `DELETE FROM reel_comment_likes
             WHERE comment_id = ? AND user_id = ?`,
            [commentId, userId],
            err => {
                if (err) {
                    console.error("Reel comment unlike error:", err);

                    return res.status(500).json({
                        message: "Could not unlike comment."
                    });
                }

                res.json({
                    message: "Comment unliked."
                });
            }
        );
    }
);

// DELETE YOUR OWN REEL

app.delete("/api/reels/:id", requireAuth, (req, res) => {
    const reelId = req.params.id;
    const userId = req.session.userId;

    if (!/^\d+$/.test(reelId)) {
        return res.status(400).json({
            message: "Invalid Reel ID."
        });
    }

    db.query(
        "SELECT * FROM reels WHERE id = ? AND user_id = ?",
        [reelId, userId],
        (err, results) => {
            if (err) {
                console.error("Find Reel for deletion error:", err);

                return res.status(500).json({
                    message: "Something went wrong."
                });
            }

            if (results.length === 0) {
                return res.status(404).json({
                    message: "Reel not found or not yours."
                });
            }

            const reel = results[0];

            // Delete comment likes before deleting the comments.
            db.query(
                `DELETE FROM reel_comment_likes
                 WHERE comment_id IN (
                     SELECT id
                     FROM reel_comments
                     WHERE reel_id = ?
                 )`,
                [reel.id],
                likeDeleteErr => {
                    if (likeDeleteErr) {
                        console.error(
                            "Delete Reel comment likes error:",
                            likeDeleteErr
                        );

                        return res.status(500).json({
                            message: "Could not delete Reel comment likes."
                        });
                    }

                    db.query(
                        "DELETE FROM reel_comments WHERE reel_id = ?",
                        [reel.id],
                        commentDeleteErr => {
                            if (commentDeleteErr) {
                                console.error(
                                    "Delete Reel comments error:",
                                    commentDeleteErr
                                );

                                return res.status(500).json({
                                    message: "Could not delete Reel comments."
                                });
                            }

                            db.query(
                                "DELETE FROM reel_likes WHERE reel_id = ?",
                                [reel.id],
                                reelLikeDeleteErr => {
                                    if (reelLikeDeleteErr) {
                                        console.error(
                                            "Delete Reel likes error:",
                                            reelLikeDeleteErr
                                        );

                                        return res.status(500).json({
                                            message: "Could not delete Reel likes."
                                        });
                                    }

                                    db.query(
                                        "DELETE FROM reels WHERE id = ? AND user_id = ?",
                                        [reel.id, userId],
                                        deleteErr => {
                                            if (deleteErr) {
                                                console.error(
                                                    "Delete Reel error:",
                                                    deleteErr
                                                );

                                                return res.status(500).json({
                                                    message: "Could not delete Reel."
                                                });
                                            }

                                            const filePath = path.join(
                                                videoDir,
                                                path.basename(reel.video_path)
                                            );

                                            fs.unlink(filePath, () => {});

                                            res.json({
                                                message: "Reel deleted successfully."
                                            });
                                        }
                                    );
                                }
                            );
                        }
                    );
                }
            );
        }
    );
});


// ==========================================
// RECIPE FAVOURITES
// ==========================================

// GET ALL MY FAVOURITE RECIPES

app.get("/api/favourites", requireAuth, (req, res) => {
    const userId = req.session.userId;

    const sql = `
        SELECT
            recipes.*,
            users.id AS uploader_id,
            users.username AS uploader_name,
            users.profile_picture AS uploader_picture,
            recipe_favourites.created_at AS favourited_at
        FROM recipe_favourites
        JOIN recipes ON recipe_favourites.recipe_id = recipes.id
        LEFT JOIN users ON recipes.user_id = users.id
        WHERE recipe_favourites.user_id = ?
        ORDER BY recipe_favourites.created_at DESC
    `;

    db.query(sql, [userId], (err, results) => {
        if (err) {
            console.error("Load favourites error:", err);
            return res.status(500).json({
                message: "Could not load your favourites."
            });
        }

        res.json(results);
    });
});

// GET MY FAVOURITE RECIPE IDS

app.get("/api/favourites/ids", requireAuth, (req, res) => {
    const userId = req.session.userId;

    db.query(
        "SELECT recipe_id FROM recipe_favourites WHERE user_id = ?",
        [userId],
        (err, results) => {
            if (err) {
                console.error("Favourite IDs error:", err);
                return res.status(500).json({
                    message: "Could not load favourite IDs."
                });
            }

            res.json(results.map(item => Number(item.recipe_id)));
        }
    );
});

// ADD A RECIPE TO FAVOURITES

app.post("/api/favourites/:recipeId", requireAuth, (req, res) => {
    const recipeId = req.params.recipeId;
    const userId = req.session.userId;

    if (!/^\d+$/.test(recipeId)) {
        return res.status(400).json({
            message: "Invalid recipe ID."
        });
    }

    db.query(
        "SELECT id FROM recipes WHERE id = ?",
        [recipeId],
        (err, recipes) => {
            if (err) {
                console.error("Find recipe error:", err);
                return res.status(500).json({
                    message: "Database error."
                });
            }

            if (recipes.length === 0) {
                return res.status(404).json({
                    message: "Recipe not found."
                });
            }

            db.query(
                `INSERT IGNORE INTO recipe_favourites
                 (user_id, recipe_id)
                 VALUES (?, ?)`,
                [userId, recipeId],
                insertErr => {
                    if (insertErr) {
                        console.error("Add favourite error:", insertErr);
                        return res.status(500).json({
                            message: "Could not save this favourite."
                        });
                    }

                    res.json({
                        message: "Recipe added to favourites!",
                        favourited: true
                    });
                }
            );
        }
    );
});

// REMOVE A RECIPE FROM FAVOURITES

app.delete("/api/favourites/:recipeId", requireAuth, (req, res) => {
    const recipeId = req.params.recipeId;
    const userId = req.session.userId;

    if (!/^\d+$/.test(recipeId)) {
        return res.status(400).json({
            message: "Invalid recipe ID."
        });
    }

    db.query(
        `DELETE FROM recipe_favourites
         WHERE user_id = ? AND recipe_id = ?`,
        [userId, recipeId],
        err => {
            if (err) {
                console.error("Remove favourite error:", err);
                return res.status(500).json({
                    message: "Could not remove this favourite."
                });
            }

            res.json({
                message: "Recipe removed from favourites.",
                favourited: false
            });
        }
    );
});


// ==========================================
// UPLOAD ERROR HANDLER
// ==========================================

app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        return res.status(400).json({
            message: err.code === "LIMIT_FILE_SIZE"
                ? "The uploaded file is too large."
                : err.message
        });
    }

    if (err) {
        return res.status(400).json({
            message: err.message || "Something went wrong."
        });
    }

    next();
});

// ==========================================
// START SERVER
// ==========================================

app.listen(PORT, () => {
    console.log(`RecipeNest is running at http://localhost:${PORT}`);
});